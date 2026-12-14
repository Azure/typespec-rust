import "@typespec/http";

using TypeSpec.Http;

@service
namespace ResponseFormats;

model Widget {
  name: string;
}

model XmlWidget {
  name: string;
}

@get
@route("/widget")
op getWidget(): {
  @statusCode statusCode: 200;
  @header contentType: "application/json";
  @body body: Widget;
} | {
  @statusCode statusCode: 201;
  @header contentType: "application/xml";
  @body body: Widget;
};

@get
@route("/different-widgets")
op getDifferentWidgets(): {
  @statusCode statusCode: 200;
  @header contentType: "application/json";
  @body body: Widget;
} | {
  @statusCode statusCode: 201;
  @header contentType: "application/xml";
  @body body: XmlWidget;
};
