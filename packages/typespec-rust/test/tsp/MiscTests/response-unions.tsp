using Azure.ClientGenerator.Core;
using Http;

namespace MiscTests;

model MiscTestsClientGetWidgetResult {
  id: string;
}

model MiscTestsClientGetDifferentShapesResult {
  id: string;
  headers?: MiscTestsClientGetWidgetResultHeaders;
  empty?: MiscTestsClientGetEmptyResult;
}

model MiscTestsClientGetWidgetResultHeaders {
  requestId: string;
}

model MiscTestsClientGetEmptyResult {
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
  @bodyRoot body: MiscTestsClientGetWidgetResult;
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
  @bodyRoot body: MiscTestsClientGetWidgetResult;
}

model DifferentResponse {
  @statusCode statusCode: 201;
  @bodyRoot body: MiscTestsClientGetDifferentShapesResult;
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

model BinaryResponse {
  @statusCode statusCode: 200;
  @header contentType: "application/octet-stream";
  @header("x-ms-request-id") requestId: string;
  @body body: bytes;
}

@route("/widgets/binary-or-empty")
@get
op getBinaryOrEmpty(): BinaryResponse | NoContentResponse;

@route("/widgets/binary-or-json")
@get
op getBinaryOrJson(): BinaryResponse | DifferentResponse;

model WidgetsWithoutNextLink {
  @pageItems
  values: Widget[];
}

@route("/widgets/single-page")
@get
@list
op listSinglePageWidgets(): NoContentResponse | {
  @statusCode statusCode: 200;
  @bodyRoot body: WidgetsWithoutNextLink;
};

@route("/widgets/header-pages")
@get
@list
#suppress "@azure-tools/typespec-client-generator-core/client-option" "Exercise the page iterator API."
@clientOption("forcePageIterator", true, "rust")
op listHeaderWidgets(@continuationToken @query cursor?: string): NoContentResponse | {
  @statusCode statusCode: 200;
  @continuationToken @header("x-ms-next-token") nextToken?: string;
  @bodyRoot body: WidgetsWithoutNextLink;
};

#suppress "@azure-tools/typespec-azure-core/union-enums-invalid-kind" "Exercise an untagged response payload."
union WidgetOrCount {
  Widget,
  int32,
}

#suppress "@azure-tools/typespec-azure-core/union-enums-invalid-kind" "Exercise an untagged response payload."
union TextOrFlag {
  string,
  boolean,
}

@route("/widgets/untagged-shapes")
@get
op getUntaggedShapes(): NoContentResponse | {
  @statusCode statusCode: 200;
  @header contentType: "application/json";
  @body body: WidgetOrCount;
} | {
  @statusCode statusCode: 201;
  @header contentType: "application/json";
  @body body: TextOrFlag;
};

@discriminator("kind")
model WidgetJob {
  kind: string;
}

model CompletedWidgetJob extends WidgetJob {
  kind: "completed";
}

@route("/widgets/discriminated-shapes")
@get
op getDiscriminatedShapes(): NoContentResponse | {
  @statusCode statusCode: 200;
  @body body: ChatRequestMessage;
} | {
  @statusCode statusCode: 201;
  @body body: WidgetJob;
};
