import "@azure-tools/typespec-client-generator-core";
import "@azure-tools/typespec-azure-core";
import "@typespec/http";
import "@typespec/xml";

using Azure.ClientGenerator.Core;
using TypeSpec.Http;

@service(#{
  title: "Alternate types tests",
})
namespace AlternateTypes;

model CrateAlternateType {
    thing: CrateTypeToReplace;
}

model CrateTypeToReplace {}

model ExternalType {
    thing: ExternalTypeToReplace;
}

model ExternalTypeToReplace{};

model ExternalXmlTypeToReplace {}

model ExternalJsonTypeToReplace {}

model RootHandWrittenTypeToReplace {}

model RootHandWrittenXmlTypeToReplace {}

model DurationXml {}

scalar HttpRangeString extends string;

model ReplaceScalarType {
    range: HttpRangeString;
};

@route("/handwritten-type")
op bodyWithHandwrittenType(@body body: CrateTypeToReplace): void;

@route("/external-type")
op bodyWithExternalType(@body body: ExternalTypeToReplace): void;

@route("/header-external-type")
op externalHeaderParam(@header("value") value: HttpRangeString): void;

@get
@route("/external-response")
op externalResponse(): {
    @header contentType: "application/xml";
    @access(Access.internal, "rust")
    @header("x-ms-request-id") requestId: string;
    @header("x-ms-request-priority") effectiveRequestPriority?: string;
    @body body: ExternalXmlTypeToReplace;
};

@get
@route("/external-json-response")
op externalJsonResponse(): {
    @header contentType: "application/json";
    @header("x-ms-request-priority") effectiveRequestPriority?: string;
    @body body: ExternalJsonTypeToReplace;
};

@get
@route("/duration-xml-response")
op durationXmlResponse(): {
    @header contentType: "application/json";
    @header("x-ms-request-priority") effectiveRequestPriority?: string;
    @body body: DurationXml;
};

@get
@route("/handwritten-response")
op handwrittenResponse(): {
    @header contentType: "application/json";
    @header("x-ms-request-priority") effectiveRequestPriority?: string;
    @body body: CrateTypeToReplace;
};

@get
@route("/root-handwritten-response")
op rootHandwrittenResponse(): {
    @header contentType: "application/json";
    @header("x-ms-request-priority") effectiveRequestPriority?: string;
    @body body: RootHandWrittenTypeToReplace;
};

@get
@route("/root-handwritten-xml-response")
op rootHandwrittenXmlResponse(): {
    @header contentType: "application/xml";
    @header("x-ms-request-priority") effectiveRequestPriority?: string;
    @body body: RootHandWrittenXmlTypeToReplace;
};

@@access(AlternateTypes.CrateAlternateType, Access.public);
@@usage(AlternateTypes.CrateAlternateType, Usage.output);

@@access(AlternateTypes.ExternalType, Access.public);
@@usage(AlternateTypes.ExternalType, Usage.output);

@@access(AlternateTypes.ReplaceScalarType, Access.public);
@@usage(AlternateTypes.ReplaceScalarType, Usage.output);

@@alternateType(CrateTypeToReplace,
  {
    identity: "crate::models::HandWrittenType",
  },
  "rust"
);

@@alternateType(ExternalTypeToReplace,
  {
    identity: "time::Duration",
  },
  "rust"
);

@@alternateType(ExternalXmlTypeToReplace,
  {
    identity: "time::Duration",
  },
  "rust"
);

@@alternateType(ExternalJsonTypeToReplace,
  {
    identity: "time::Duration",
  },
  "rust"
);

@@alternateType(RootHandWrittenTypeToReplace,
  {
    identity: "crate::RootHandWrittenType",
  },
  "rust"
);

@@alternateType(RootHandWrittenXmlTypeToReplace,
  {
    identity: "crate::RootHandWrittenType",
  },
  "rust"
);

@@alternateType(HttpRangeString,
  {
    identity: "crate::models::HandWrittenType",
  },
  "rust"
);
