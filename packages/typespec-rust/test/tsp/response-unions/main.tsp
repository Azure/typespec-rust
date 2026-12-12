import "@azure-tools/typespec-client-generator-core";
import "@typespec/http";

using Azure.ClientGenerator.Core;
using Http;

@service(#{ title: "Response unions" })
@server("https://example.com")
namespace ResponseUnions;

model Widget {
  id: string;
}

model ResponseUnionsClientGetWidgetResult {
  id: string;
}

model ResponseUnionsClientGetDifferentShapesResult {
  id: string;
  headers?: ResponseUnionsClientGetWidgetResultHeaders;
  empty?: ResponseUnionsClientGetEmptyResult;
}

model ResponseUnionsClientGetWidgetResultHeaders {
  requestId: string;
}

model ResponseUnionsClientGetEmptyResult {
  id: string;
}

model WidgetPage {
  @pageItems
  values: Widget[];

  @nextLink
  nextLink?: string;
}

model OkResponse {
  @statusCode statusCode: 200;
  @header("x-ms-request-id") requestId: string;
  @bodyRoot body: ResponseUnionsClientGetWidgetResult;
}

model NoContentResponse {
  @statusCode statusCode: 204;
  @header("x-ms-request-id") requestId: string;
}

model PageResponse {
  @statusCode statusCode: 200;
  @bodyRoot body: WidgetPage;
}

model PartialResponse {
  @statusCode statusCode: 206;
  @bodyRoot body: ResponseUnionsClientGetWidgetResult;
}

model DifferentResponse {
  @statusCode statusCode: 201;
  @bodyRoot body: ResponseUnionsClientGetDifferentShapesResult;
}

@route("/widgets/{id}")
@get
op getWidget(@path id: string): NoContentResponse | OkResponse;

@route("/widgets/different-shapes")
@get
op getDifferentShapes(): OkResponse | DifferentResponse;

@route("/widgets/same-shape")
@get
op getSameShape(): OkResponse | PartialResponse;

@route("/widgets/empty")
@get
op getEmpty(): NoContentResponse;

@route("/widgets")
@list
op listWidgets(): NoContentResponse | PageResponse;
