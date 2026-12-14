// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

use azure_core::{
    http::{
        headers::{HeaderName, Headers},
        AsyncRawResponse, HttpClient, Request, StatusCode, Transport,
    },
    Bytes, Result,
};
use futures::{stream, StreamExt as _, TryStreamExt as _};
use misc_tests::{models::*, MiscTestsClient, MiscTestsClientOptions};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
};

#[derive(Debug)]
struct ScriptedTransport(Mutex<VecDeque<(Option<&'static str>, AsyncRawResponse)>>);

#[async_trait::async_trait]
impl HttpClient for ScriptedTransport {
    async fn execute_request(&self, request: &Request) -> Result<AsyncRawResponse> {
        let (query, response) = self
            .0
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected request");
        assert_eq!(request.url().query(), query);
        Ok(response)
    }
}

fn client(
    responses: impl IntoIterator<Item = (Option<&'static str>, AsyncRawResponse)>,
) -> Result<MiscTestsClient> {
    let transport = Arc::new(ScriptedTransport(Mutex::new(
        responses.into_iter().collect(),
    )));
    let mut options = MiscTestsClientOptions::default();
    options.client_options.transport = Some(Transport::new(transport));
    MiscTestsClient::with_no_credential("https://example.test", Some(options))
}

fn headers(next_token: Option<&'static str>) -> Headers {
    let mut headers = Headers::new();
    headers.insert(HeaderName::from_static("x-ms-request-id"), "test-request");
    if let Some(next_token) = next_token {
        headers.insert(HeaderName::from_static("x-ms-next-token"), next_token);
    }
    headers
}

fn response(status: StatusCode, body: &'static [u8]) -> AsyncRawResponse {
    AsyncRawResponse::from_bytes(status, headers(None), body)
}

#[tokio::test]
async fn mixed_binary_response_keeps_the_stream_lazy() -> Result<()> {
    let reads = Arc::new(AtomicUsize::new(0));
    let stream_reads = reads.clone();
    let body = stream::iter([
        Ok(Bytes::from_static(b"first")),
        Ok(Bytes::from_static(b"second")),
    ])
    .inspect(move |_| {
        stream_reads.fetch_add(1, Ordering::Relaxed);
    });
    let client = client([
        (
            None,
            AsyncRawResponse::new(StatusCode::Ok, headers(None), Box::pin(body)),
        ),
        (None, response(StatusCode::NoContent, b"")),
    ])?;

    let result = client.get_binary_or_empty(None).await?;
    assert_eq!(result.request_id()?.as_deref(), Some("test-request"));
    let MiscTestsClientGetBinaryOrEmptyResult::Ok(result) = result else {
        panic!("expected the binary response");
    };
    assert_eq!(reads.load(Ordering::Relaxed), 0);
    assert_eq!(result.into_body().collect().await?.as_ref(), b"firstsecond");
    assert_eq!(reads.load(Ordering::Relaxed), 2);

    let result = client.get_binary_or_empty(None).await?;
    assert_eq!(result.status(), StatusCode::NoContent);
    assert_eq!(result.request_id()?.as_deref(), Some("test-request"));
    assert!(matches!(
        result,
        MiscTestsClientGetBinaryOrEmptyResult::NoContent(_)
    ));
    Ok(())
}

#[tokio::test]
async fn mixed_binary_response_buffers_the_json_variant() -> Result<()> {
    let client = client([(None, response(StatusCode::Created, br#"{"id":"json"}"#))])?;
    let result = client.get_binary_or_json(None).await?;
    assert_eq!(result.request_id()?.as_deref(), Some("test-request"));
    let MiscTestsClientGetBinaryOrJsonResult::Created(result) = result else {
        panic!("expected the JSON response");
    };
    assert_eq!(result.into_model()?.id.as_deref(), Some("json"));
    Ok(())
}

#[tokio::test]
async fn header_continuation_yields_a_terminal_no_content_page() -> Result<()> {
    let client = client([
        (
            None,
            AsyncRawResponse::from_bytes(
                StatusCode::Ok,
                headers(Some("page2")),
                br#"{"values":[{"name":"first"}]}"#.as_slice(),
            ),
        ),
        (
            Some("cursor=page2"),
            AsyncRawResponse::from_bytes(
                StatusCode::NoContent,
                headers(Some("must-not-follow")),
                b"".as_slice(),
            ),
        ),
    ])?;
    let mut pages = client.list_header_widgets(None)?;
    let first = pages.try_next().await?.expect("expected the first page");
    let MiscTestsClientListHeaderWidgetsResult::Ok(first) = first else {
        panic!("expected the page with items");
    };
    assert_eq!(first.into_model()?.values[0].name.as_deref(), Some("first"));

    let last = pages.try_next().await?.expect("expected the terminal page");
    assert!(matches!(
        last,
        MiscTestsClientListHeaderWidgetsResult::NoContent(_)
    ));
    assert_eq!(last.status(), StatusCode::NoContent);
    assert_eq!(last.request_id()?.as_deref(), Some("test-request"));
    assert!(pages.try_next().await?.is_none());
    Ok(())
}

#[tokio::test]
async fn pager_without_continuation_yields_only_body_items() -> Result<()> {
    let client = client([
        (
            None,
            response(StatusCode::Ok, br#"{"values":[{"name":"single"}]}"#),
        ),
        (None, response(StatusCode::NoContent, b"")),
    ])?;
    let items = client
        .list_single_page_widgets(None)?
        .try_collect::<Vec<_>>()
        .await?;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].name.as_deref(), Some("single"));
    assert!(client
        .list_single_page_widgets(None)?
        .try_next()
        .await?
        .is_none());
    Ok(())
}

#[tokio::test]
async fn next_link_pager_yields_items_then_stops_on_no_content() -> Result<()> {
    let client = client([
        (
            None,
            response(
                StatusCode::Ok,
                br#"{"values":[{"name":"first"}],"nextLink":"?cursor=page2"}"#,
            ),
        ),
        (
            Some("cursor=page2"),
            response(
                StatusCode::Ok,
                br#"{"values":[{"name":"second"}],"nextLink":"?cursor=end"}"#,
            ),
        ),
        (Some("cursor=end"), response(StatusCode::NoContent, b"")),
        (None, response(StatusCode::Ok, b"invalid JSON")),
    ])?;
    let items = client.list_widgets(None)?.try_collect::<Vec<_>>().await?;
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].name.as_deref(), Some("first"));
    assert_eq!(items[1].name.as_deref(), Some("second"));
    assert!(client.list_widgets(None)?.try_next().await.is_err());
    Ok(())
}
