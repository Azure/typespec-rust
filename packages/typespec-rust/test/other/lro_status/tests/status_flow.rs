use azure_core::{
    http::{
        headers::{HeaderName, Headers},
        poller::{PollerOptions, PollerStatus, StatusMonitor},
        AsyncRawResponse, ClientOptions, HttpClient, StatusCode, Transport,
    },
    Result,
};
use futures::TryStreamExt;
use lro_status::{
    clients::{LroStatusTestClient, LroStatusTestClientOptions, LroStatusTestSnapshotsClient},
    models::{
        LroStatusTestSnapshotsClientBeginAsyncActionOptions,
        LroStatusTestSnapshotsClientBeginAsyncMonitorOptions,
        LroStatusTestSnapshotsClientBeginBodyMonitorOptions,
        LroStatusTestSnapshotsClientBeginCollisionOptions,
        LroStatusTestSnapshotsClientBeginHeaderMonitorOptions,
        LroStatusTestSnapshotsClientBeginMinimalOptions,
        LroStatusTestSnapshotsClientBeginMixedOptions,
        LroStatusTestSnapshotsClientBeginMonitorOptions,
        LroStatusTestSnapshotsClientBeginStatusFlowOperationStatus,
        LroStatusTestSnapshotsClientBeginStatusFlowOptions, Snapshot, SnapshotStatus,
    },
};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

#[derive(Debug)]
struct ScriptedClient {
    responses: Mutex<VecDeque<&'static str>>,
    requests: Mutex<Vec<(String, String)>>,
}

#[async_trait::async_trait]
impl HttpClient for ScriptedClient {
    async fn execute_request(
        &self,
        request: &azure_core::http::Request,
    ) -> Result<AsyncRawResponse> {
        self.respond(request, StatusCode::Ok)
    }
}

impl ScriptedClient {
    fn respond(
        &self,
        request: &azure_core::http::Request,
        status: StatusCode,
    ) -> Result<AsyncRawResponse> {
        self.respond_with_header(request, status, "operation-location")
    }

    fn respond_with_header(
        &self,
        request: &azure_core::http::Request,
        status: StatusCode,
        polling_header: &'static str,
    ) -> Result<AsyncRawResponse> {
        let mut requests = self.requests.lock().unwrap();
        requests.push((
            request.method().as_str().to_owned(),
            request.url().path().to_owned(),
        ));
        let body = self
            .responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected HTTP request");
        let mut headers = Headers::new();
        if requests.len() == 1 {
            headers.insert(
                HeaderName::from_static(polling_header),
                "http://localhost/operations/create",
            );
        }
        Ok(AsyncRawResponse::from_bytes(status, headers, body))
    }
}

fn scripted(responses: &[&'static str]) -> (LroStatusTestSnapshotsClient, Arc<ScriptedClient>) {
    let script = Arc::new(ScriptedClient {
        responses: Mutex::new(responses.iter().copied().collect()),
        requests: Mutex::new(Vec::new()),
    });
    (client_with_transport(script.clone()), script)
}

fn client_with_transport(transport: Arc<dyn HttpClient>) -> LroStatusTestSnapshotsClient {
    LroStatusTestClient::with_no_credential(
        "http://localhost",
        Some(LroStatusTestClientOptions {
            client_options: ClientOptions {
                transport: Some(Transport::new(transport)),
                ..Default::default()
            },
        }),
    )
    .unwrap()
    .get_lro_status_test_snapshots_client()
}

fn options() -> PollerOptions<'static> {
    PollerOptions {
        frequency: azure_core::time::Duration::seconds(1),
        ..Default::default()
    }
}

#[derive(Debug)]
struct LinkedClient {
    responses: Mutex<VecDeque<AsyncRawResponse>>,
    requests: Mutex<Vec<(String, String)>>,
}

#[async_trait::async_trait]
impl HttpClient for LinkedClient {
    async fn execute_request(
        &self,
        request: &azure_core::http::Request,
    ) -> Result<AsyncRawResponse> {
        self.requests.lock().unwrap().push((
            request.method().as_str().to_owned(),
            request.url().path().to_owned(),
        ));
        Ok(self
            .responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected request"))
    }
}

fn linked_response(body: String, polling: Option<&str>, result: Option<&str>) -> AsyncRawResponse {
    let mut headers = Headers::new();
    if let Some(polling) = polling {
        headers.insert("operation-location", polling.to_owned());
    }
    if let Some(result) = result {
        headers.insert("location", result.to_owned());
    }
    AsyncRawResponse::from_bytes(StatusCode::Ok, headers, body)
}

fn linked(responses: Vec<AsyncRawResponse>) -> (LroStatusTestSnapshotsClient, Arc<LinkedClient>) {
    let script = Arc::new(LinkedClient {
        responses: Mutex::new(responses.into()),
        requests: Mutex::new(Vec::new()),
    });
    (client_with_transport(script.clone()), script)
}

#[tokio::test]
async fn terminal_monitors_ignore_missing_or_malformed_unused_links() {
    for body_link in [false, true] {
        for subsequent in [false, true] {
            for link in [None, Some("http://[")] {
                for status in ["Succeeded", "Failed", "Canceled", "Cancelled"] {
                    let mut responses = vec![];
                    if subsequent {
                        responses.push(linked_response(
                            r#"{"status":"Running","location":"http://localhost/operations/first"}"#.into(),
                            Some("http://localhost/operations/first"),
                            Some("http://localhost/result"),
                        ));
                    }
                    let monitor = match link {
                        Some(link) => format!(r#"{{"status":"{status}","location":"{link}"}}"#),
                        None => format!(r#"{{"status":"{status}"}}"#),
                    };
                    responses.push(linked_response(
                        monitor.clone(),
                        link,
                        Some(if status == "Succeeded" {
                            "http://localhost/result"
                        } else {
                            "http://["
                        }),
                    ));
                    if !body_link && status == "Succeeded" {
                        responses.push(linked_response(
                            r#"{"id":"snapshot","status":"ready"}"#.into(),
                            None,
                            None,
                        ));
                    }
                    let (client, script) = linked(responses);
                    let result = if body_link {
                        client
                            .begin_body_monitor(Some(
                                LroStatusTestSnapshotsClientBeginBodyMonitorOptions {
                                    method_options: options(),
                                },
                            ))
                            .unwrap()
                            .await
                            .map(|response| response.to_raw_response())
                    } else {
                        client
                            .begin_header_monitor(Some(
                                LroStatusTestSnapshotsClientBeginHeaderMonitorOptions {
                                    method_options: options(),
                                },
                            ))
                            .unwrap()
                            .await
                            .map(|response| response.to_raw_response())
                    };
                    if status == "Succeeded" {
                        let response = result.unwrap();
                        assert_eq!(
                            response.body().as_ref(),
                            if body_link {
                                monitor.as_bytes()
                            } else {
                                br#"{"id":"snapshot","status":"ready"}"#
                            }
                        );
                    } else {
                        let error = result.unwrap_err();
                        assert!(
                            !matches!(error.kind(), azure_core::error::ErrorKind::DataConversion),
                            "{error:?}"
                        );
                    }
                    let requests = script.requests.lock().unwrap();
                    assert_eq!(
                        requests[0],
                        (
                            "POST".into(),
                            if body_link {
                                "/snapshots/body-monitor"
                            } else {
                                "/snapshots/header-monitor"
                            }
                            .into()
                        )
                    );
                    if subsequent {
                        assert_eq!(requests[1], ("GET".into(), "/operations/first".into()));
                    }
                    if !body_link && status == "Succeeded" {
                        assert_eq!(requests.last().unwrap(), &("GET".into(), "/result".into()));
                    }
                    assert_eq!(
                        requests.len(),
                        1 + usize::from(subsequent)
                            + usize::from(!body_link && status == "Succeeded")
                    );
                    assert!(script.responses.lock().unwrap().is_empty());
                }
            }
        }
    }
}

#[tokio::test]
async fn progressing_body_monitors_require_a_usable_initial_link() {
    for body in [
        r#"{"status":"Running"}"#,
        r#"{"status":"future-state","location":"http://["}"#,
    ] {
        let (client, script) = linked(vec![linked_response(body.into(), None, None)]);
        assert!(client.begin_body_monitor(None).unwrap().await.is_err());
        assert_eq!(script.requests.lock().unwrap().len(), 1);
    }
}

#[tokio::test]
async fn progressing_headers_follow_updates_and_reuse_previous_links() {
    let (client, script) = linked(vec![
        linked_response(
            r#"{"status":"Running"}"#.into(),
            Some("http://localhost/operations/first"),
            Some("http://localhost/result"),
        ),
        linked_response(
            r#"{"status":"future-state"}"#.into(),
            Some("http://localhost/operations/second"),
            None,
        ),
        linked_response(r#"{"status":"Running"}"#.into(), None, None),
        linked_response(r#"{"status":"Succeeded"}"#.into(), Some("http://["), None),
        linked_response(r#"{"id":"snapshot"}"#.into(), None, None),
    ]);
    client
        .begin_header_monitor(Some(
            LroStatusTestSnapshotsClientBeginHeaderMonitorOptions {
                method_options: options(),
            },
        ))
        .unwrap()
        .await
        .unwrap();
    assert_eq!(
        *script.requests.lock().unwrap(),
        [
            ("POST".into(), "/snapshots/header-monitor".into()),
            ("GET".into(), "/operations/first".into()),
            ("GET".into(), "/operations/second".into()),
            ("GET".into(), "/operations/second".into()),
            ("GET".into(), "/result".into()),
        ]
    );
    assert!(script.responses.lock().unwrap().is_empty());
}

#[tokio::test]
async fn required_polling_and_final_result_headers_are_still_validated() {
    for (status, polling, result) in [
        ("Running", Some("http://["), None),
        ("Succeeded", None, Some("http://[")),
    ] {
        let (client, script) = linked(vec![linked_response(
            format!(r#"{{"status":"{status}"}}"#),
            polling,
            result,
        )]);
        assert!(client.begin_header_monitor(None).unwrap().await.is_err());
        assert_eq!(script.requests.lock().unwrap().len(), 1);
    }
}

#[tokio::test]
async fn terminal_monitor_with_bad_polling_header_still_fetches_original_result() {
    let (client, script) = linked(vec![
        linked_response(r#"{"status":"Succeeded"}"#.into(), Some("http://["), None),
        linked_response(r#"{"id":"snapshot"}"#.into(), None, None),
    ]);
    let result = client
        .begin_monitor("1.0", None)
        .unwrap()
        .await
        .unwrap()
        .into_model()
        .unwrap();
    assert_eq!(result.id.as_deref(), Some("snapshot"));
    assert_eq!(
        *script.requests.lock().unwrap(),
        [
            ("POST".into(), "/snapshots/monitor".into()),
            ("GET".into(), "/snapshots/monitor".into()),
        ]
    );
    assert!(script.responses.lock().unwrap().is_empty());
}

#[derive(Debug)]
struct MixedClient {
    initial_status: StatusCode,
    script: ScriptedClient,
}

#[async_trait::async_trait]
impl HttpClient for MixedClient {
    async fn execute_request(
        &self,
        request: &azure_core::http::Request,
    ) -> Result<AsyncRawResponse> {
        assert_eq!(
            request
                .headers()
                .get_optional_string(&HeaderName::from_static("x-is-initial"))
                .as_deref(),
            Some("caller-value")
        );
        let initial = self.script.requests.lock().unwrap().is_empty();
        self.script.respond(
            request,
            if initial {
                self.initial_status
            } else {
                StatusCode::Ok
            },
        )
    }
}

#[tokio::test]
async fn appconfig_resource_initialization_and_mixed_monitors_preserve_input_header() {
    for (status, initial, monitor) in [
        (
            StatusCode::Created,
            r#"{"id":"snapshot","status":"provisioning"}"#,
            true,
        ),
        (
            StatusCode::Created,
            r#"{"id":"snapshot","status":"InProgress"}"#,
            true,
        ),
        (StatusCode::Created, r#"{"status":"Succeeded"}"#, true),
        (StatusCode::Created, r#"{"status":"Failed"}"#, true),
        (StatusCode::Created, r#"{}"#, true),
        (StatusCode::Created, "", true),
        (StatusCode::Accepted, r#"{"status":"Running"}"#, true),
        (StatusCode::Accepted, r#"{"status":"Succeeded"}"#, false),
    ] {
        let mut responses = VecDeque::from([initial]);
        if monitor {
            responses.push_back(r#"{"status":"Succeeded"}"#);
        }
        responses.push_back(r#"{"id":"snapshot","status":"ready"}"#);
        let transport = Arc::new(MixedClient {
            initial_status: status,
            script: ScriptedClient {
                responses: Mutex::new(responses),
                requests: Mutex::new(Vec::new()),
            },
        });
        let client = LroStatusTestClient::with_no_credential(
            "http://localhost",
            Some(LroStatusTestClientOptions {
                client_options: ClientOptions {
                    transport: Some(Transport::new(transport.clone())),
                    ..Default::default()
                },
            }),
        )
        .unwrap()
        .get_lro_status_test_snapshots_client();
        let output: Snapshot = client
            .begin_mixed(
                "caller-value".into(),
                Some(LroStatusTestSnapshotsClientBeginMixedOptions {
                    method_options: options(),
                }),
            )
            .unwrap()
            .await
            .unwrap()
            .into_body()
            .json()
            .unwrap();
        assert_eq!(output.id.as_deref(), Some("snapshot"));
        assert!(matches!(output.status, Some(SnapshotStatus::Ready)));
        let requests = transport.script.requests.lock().unwrap();
        assert_eq!(requests.len(), if monitor { 3 } else { 2 });
        assert_eq!(requests[0], ("PUT".into(), "/snapshots/mixed".into()));
        if monitor {
            assert_eq!(requests[1], ("GET".into(), "/operations/create".into()));
        }
        assert_eq!(
            requests.last().unwrap(),
            &("GET".into(), "/snapshots/mixed".into())
        );
        assert!(transport.script.responses.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn initial_monitor_rejects_empty_or_invalid_status() {
    for invalid in ["", r#"{"status":42}"#, "{"] {
        let (client, script) = scripted(&[invalid]);
        assert!(client.begin_monitor("1.0", None).unwrap().await.is_err());
        assert_eq!(script.requests.lock().unwrap().len(), 1);
    }
}

#[tokio::test]
async fn missing_or_null_monitor_status_errors_for_initial_and_subsequent_monitors() {
    for missing in ["{}", r#"{"status":null}"#] {
        for minimal in [false, true] {
            for subsequent in [false, true] {
                let mut responses = vec![];
                if subsequent {
                    responses.push(r#"{"status":"Running"}"#);
                }
                responses.push(missing);
                let (client, script) = scripted(&responses);
                let error = if minimal {
                    client
                        .begin_minimal(
                            "1.0",
                            Some(LroStatusTestSnapshotsClientBeginMinimalOptions {
                                method_options: options(),
                            }),
                        )
                        .unwrap()
                        .await
                        .unwrap_err()
                } else {
                    client
                        .begin_monitor(
                            "1.0",
                            Some(LroStatusTestSnapshotsClientBeginMonitorOptions {
                                method_options: options(),
                            }),
                        )
                        .unwrap()
                        .await
                        .unwrap_err()
                };
                assert!(error.to_string().contains("missing an operation status"));
                assert_eq!(
                    script.requests.lock().unwrap().len(),
                    if subsequent { 2 } else { 1 }
                );
                assert!(script.responses.lock().unwrap().is_empty());
            }
        }
    }
}

#[tokio::test]
async fn monitor_subset_ignores_invalid_unrelated_fields_and_empty_status_keeps_polling() {
    let (client, script) = scripted(&[
        r#"{"status":"","requiredDetails":42}"#,
        r#"{"status":"Succeeded","requiredDetails":42}"#,
        r#"{"id":"snapshot","status":"ready"}"#,
    ]);
    let result = client
        .begin_monitor(
            "1.0",
            Some(LroStatusTestSnapshotsClientBeginMonitorOptions {
                method_options: options(),
            }),
        )
        .unwrap()
        .await
        .unwrap()
        .into_model()
        .unwrap();
    assert_eq!(result.id.as_deref(), Some("snapshot"));
    assert_eq!(script.requests.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn invalid_monitor_errors_preserve_the_deserialization_source() {
    use std::error::Error;
    for invalid in ["", "{", r#"{"status":42}"#] {
        let (client, _) = scripted(&[invalid]);
        let error = client
            .begin_minimal("1.0", None)
            .unwrap()
            .await
            .unwrap_err();
        assert!(error
            .to_string()
            .contains("invalid long-running operation status monitor"));
        assert!(error.source().is_some());
    }
}

#[tokio::test]
async fn continuing_a_started_poller_uses_monitor_rules_without_repeating_the_initial_request() {
    for (first, succeeds) in [
        (r#"{"status":"Running"}"#, true),
        (r#"{}"#, false),
        (r#"{"status":null}"#, false),
    ] {
        let (client, script) = scripted(&[
            r#"{"id":"snapshot","status":"provisioning"}"#,
            first,
            r#"{"status":"Succeeded"}"#,
            r#"{"id":"snapshot","status":"ready"}"#,
        ]);
        let mut poller = client
            .begin_status_flow(
                "1.0",
                Some(LroStatusTestSnapshotsClientBeginStatusFlowOptions {
                    method_options: options(),
                }),
            )
            .unwrap();
        poller.try_next().await.unwrap().unwrap();
        assert_eq!(
            *script.requests.lock().unwrap(),
            [("PUT".into(), "/snapshots/status-flow".into())]
        );

        let result = poller.await;
        if succeeds {
            let snapshot = result.unwrap().into_model().unwrap();
            assert_eq!(snapshot.status, Some(SnapshotStatus::Ready));
        } else {
            assert!(result
                .unwrap_err()
                .to_string()
                .contains("missing an operation status"));
        }
        let requests = script.requests.lock().unwrap();
        assert_eq!(requests[1], ("GET".into(), "/operations/create".into()));
        assert!(requests[1..].iter().all(|(method, _)| method == "GET"));
        if succeeds {
            assert_eq!(requests[2], ("GET".into(), "/operations/create".into()));
            assert_eq!(requests[3], ("GET".into(), "/snapshots/status-flow".into()));
            assert!(script.responses.lock().unwrap().is_empty());
        }
        assert_eq!(requests.len(), if succeeds { 4 } else { 2 });
    }
}

#[derive(Debug)]
struct CheckedClient {
    script: ScriptedClient,
    async_operation: bool,
}

#[async_trait::async_trait]
impl HttpClient for CheckedClient {
    async fn execute_request(
        &self,
        request: &azure_core::http::Request,
    ) -> Result<AsyncRawResponse> {
        if !self.async_operation {
            for header in ["x-poller-status", "x-is-initial"] {
                assert_eq!(
                    request
                        .headers()
                        .get_optional_string(&HeaderName::from_static(header))
                        .as_deref(),
                    Some("caller-value")
                );
            }
        }
        self.script.respond_with_header(
            request,
            StatusCode::Ok,
            if self.async_operation {
                "azure-asyncoperation"
            } else {
                "operation-location"
            },
        )
    }
}

fn checked(
    responses: &[&'static str],
    async_operation: bool,
) -> (LroStatusTestSnapshotsClient, Arc<CheckedClient>) {
    let transport = Arc::new(CheckedClient {
        script: ScriptedClient {
            responses: Mutex::new(responses.iter().copied().collect()),
            requests: Mutex::new(Vec::new()),
        },
        async_operation,
    });
    (client_with_transport(transport.clone()), transport)
}

#[tokio::test]
async fn generated_locals_preserve_caller_headers_through_final_retrieval() {
    let (client, transport) = checked(
        &[
            r#"{"status":"Succeeded","lastOperation":{"status":"Failed"}}"#,
            r#"{"status":"Succeeded"}"#,
            r#"{"id":"snapshot","status":"ready"}"#,
        ],
        false,
    );
    let result = client
        .begin_collision(
            "caller-value".into(),
            "caller-value".into(),
            Some(LroStatusTestSnapshotsClientBeginCollisionOptions {
                method_options: options(),
            }),
        )
        .unwrap()
        .await
        .unwrap()
        .into_model()
        .unwrap();
    assert_eq!(result.id.as_deref(), Some("snapshot"));
    assert_eq!(
        *transport.script.requests.lock().unwrap(),
        vec![
            ("PUT".into(), "/snapshots/collision".into()),
            ("GET".into(), "/operations/create".into()),
            ("GET".into(), "/snapshots/collision".into()),
        ]
    );
}

#[tokio::test]
async fn async_post_ignores_initial_resource_states_but_put_monitor_does_not() {
    for initial in [
        r#"{"status":"Succeeded","properties":{"provisioningState":"Succeeded"}}"#,
        r#"{"status":"Failed","properties":{"provisioningState":"Failed"}}"#,
        r#"{"status":"Canceled","properties":{"provisioningState":"Canceled"}}"#,
    ] {
        let (client, transport) = checked(
            &[initial, r#"{"status":"Succeeded"}"#, r#"{"id":"snapshot"}"#],
            true,
        );
        assert_eq!(
            client
                .begin_async_action(Some(LroStatusTestSnapshotsClientBeginAsyncActionOptions {
                    method_options: options(),
                }))
                .unwrap()
                .await
                .unwrap()
                .into_model()
                .unwrap()
                .id
                .as_deref(),
            Some("snapshot")
        );
        assert_eq!(transport.script.requests.lock().unwrap().len(), 3);

        let (client, transport) = checked(&[initial, r#"{"status":"Failed"}"#], true);
        assert!(client
            .begin_async_action(Some(LroStatusTestSnapshotsClientBeginAsyncActionOptions {
                method_options: options(),
            }))
            .unwrap()
            .await
            .is_err());
        assert_eq!(transport.script.requests.lock().unwrap().len(), 2);
    }
    let (client, transport) = checked(&[r#"{"status":"Succeeded"}"#, r#"{"id":"snapshot"}"#], true);
    assert!(client
        .begin_async_monitor(Some(LroStatusTestSnapshotsClientBeginAsyncMonitorOptions {
            method_options: options(),
        }))
        .unwrap()
        .await
        .is_ok());
    assert_eq!(transport.script.requests.lock().unwrap().len(), 2);
}

#[test]
fn provisioning_is_a_lifecycle_value_but_an_unknown_operation_status() {
    let initial: Snapshot =
        azure_core::json::from_json(br#"{"id":"snapshot","status":"provisioning"}"#).unwrap();
    assert!(matches!(initial.status, Some(SnapshotStatus::Provisioning)));
    let monitor: LroStatusTestSnapshotsClientBeginStatusFlowOperationStatus =
        azure_core::json::from_json(br#"{"status":"provisioning"}"#).unwrap();
    assert_eq!(
        monitor.status(),
        PollerStatus::UnknownValue("provisioning".to_owned())
    );
}

#[tokio::test]
async fn ignores_initial_lifecycle_status_and_preserves_raw_intermediate_responses() {
    for initial in [
        r#"{"id":"snapshot","status":"provisioning"}"#,
        r#"{"status":"Succeeded"}"#,
        r#"{"status":"Failed"}"#,
        r#"{"status":"Canceled"}"#,
        r#"{"properties":{"status":"Succeeded"}}"#,
        r#"{"lastOperation":{"status":"Succeeded"}}"#,
        r#"{"lastOperation":{"status":"Failed"}}"#,
        r#"{}"#,
        "",
    ] {
        let (client, script) = scripted(&[
            initial,
            r#"{"status":"NotStarted"}"#,
            r#"{"status":"Running"}"#,
            r#"{"status":"provisioning"}"#,
            r#"{"status":"InProgress"}"#,
            r#"{"status":"future-state"}"#,
            r#"{"status":"sUcCeEdEd"}"#,
            r#"{"id":"snapshot","status":"ready"}"#,
        ]);
        let mut poller = client
            .begin_status_flow(
                "1.0",
                Some(LroStatusTestSnapshotsClientBeginStatusFlowOptions {
                    method_options: options(),
                }),
            )
            .unwrap();
        let response = poller.try_next().await.unwrap().unwrap();
        assert_eq!(response.body().as_ref(), initial.as_bytes());
        assert_eq!(response.status(), StatusCode::Ok);
        assert_eq!(
            response
                .headers()
                .get_optional_string(&HeaderName::from_static("operation-location"))
                .as_deref(),
            Some("http://localhost/operations/create")
        );
        let output: Snapshot = poller.await.unwrap().into_body().json().unwrap();
        assert_eq!(output.id.as_deref(), Some("snapshot"));
        let requests = script.requests.lock().unwrap();
        assert_eq!(requests.len(), 8, "initial {initial}");
        assert_eq!(requests[0], ("PUT".into(), "/snapshots/status-flow".into()));
        for request in &requests[1..7] {
            assert_eq!(request, &("GET".into(), "/operations/create".into()));
        }
        assert_eq!(requests[7], ("GET".into(), "/snapshots/status-flow".into()));
        assert!(script.responses.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn honors_initial_operation_monitor_without_decoding_unneeded_required_fields() {
    for initial in [
        r#"{"status":"sUcCeEdEd"}"#,
        r#"{"status":"Succe\u0065ded"}"#,
    ] {
        let (client, script) = scripted(&[initial, r#"{"id":"snapshot","status":"ready"}"#]);
        let output: Snapshot = client
            .begin_monitor(
                "1.0",
                Some(LroStatusTestSnapshotsClientBeginMonitorOptions {
                    method_options: options(),
                }),
            )
            .unwrap()
            .await
            .unwrap()
            .into_body()
            .json()
            .unwrap();
        assert_eq!(output.id.as_deref(), Some("snapshot"));
        assert_eq!(script.requests.lock().unwrap().len(), 2);
    }
}

#[tokio::test]
async fn terminal_monitor_failure_and_both_cancellation_spellings_stop_polling() {
    for terminal in [
        r#"{"status":"fAiLeD"}"#,
        r#"{"status":"cAnCeLeD"}"#,
        r#"{"status":"cAnCeLlEd"}"#,
    ] {
        let (client, script) = scripted(&[r#"{"status":"provisioning"}"#, terminal]);
        assert!(client
            .begin_status_flow(
                "1.0",
                Some(LroStatusTestSnapshotsClientBeginStatusFlowOptions {
                    method_options: options(),
                }),
            )
            .unwrap()
            .await
            .is_err());
        assert_eq!(script.requests.lock().unwrap().len(), 2);

        let (client, script) = scripted(&[terminal]);
        assert!(client.begin_monitor("1.0", None).unwrap().await.is_err());
        assert_eq!(script.requests.lock().unwrap().len(), 1);
    }
}

#[tokio::test]
async fn malformed_monitor_status_remains_an_error() {
    for invalid in ["", r#"{"status":42}"#, "{"] {
        let (client, script) = scripted(&[r#"{"status":"provisioning"}"#, invalid]);
        assert!(client
            .begin_status_flow(
                "1.0",
                Some(LroStatusTestSnapshotsClientBeginStatusFlowOptions {
                    method_options: options(),
                }),
            )
            .unwrap()
            .await
            .is_err());
        assert_eq!(script.requests.lock().unwrap().len(), 2);
    }
}
