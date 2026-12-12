import "@azure-tools/typespec-client-generator-core";
import "@azure-tools/typespec-azure-core";
import "@typespec/http";
import "@typespec/xml";
import "./response-unions.tsp";

using Azure.ClientGenerator.Core;
using TypeSpec.Http;
using TypeSpec.Xml;

@service(#{
  title: "Various emitter tests",
})
@server(
    "{endpoint}/supplemental-path",
    "Contains supplemental path with no params",
    {
        endpoint: url,
    }
)
namespace MiscTests;

model ExpandParameter {
  @query("$expand")
  $expand?: string;
  @query clientFixed: "client";
}

model ExplodedQueryParams {
  @query(#{ name: "exploded-ints", explode: true })
  ints: int32[];

  @query(#{ name: "exploded-strings", explode: true })
  strings: string[];

  @query(#{ name: "exploded-string-enums", explode: true })
  colors: Colors[];

  @query(#{ name: "exploded-int-enums", explode: true })
  indices: Indices[];

  @query(#{ name: "optional-exploded-ints", explode: true })
  optInts?: int32[];

  @query(#{ name: "optional-exploded-strings", explode: true })
  optStrings?: string[];

  @query(#{ name: "optional-exploded-string-enums", explode: true })
  optColors?: Colors[];

  @query(#{ name: "optional-exploded-int-enums", explode: true })
  optIndices?: Indices[];
}

model LiteralNumericEnum {
  property: Indices.two;
}

model LiteralWithInvalidChar {
  name: string;
  thing?: "Foo.Bar" = "Foo.Bar";
}

model `Contains.Invalid.Chars` {
  `my.name`: string;
}

union Colors {
  string,
  blue: "blue",
  green: "green",
  yellow: "yellow",
}

union Indices {
  int32,
  one: 1,
  two: 2,
  three: 3,
}

union HasCollidingNames {
  "application/json",
  "application/*+json",
  "application/xml",
  "application/*xml",
  "application/*+xml",
  "text/plain",
};

@@access(LiteralNumericEnum, Access.public);
@@usage(LiteralNumericEnum, Usage.output);

@@access(LiteralWithInvalidChar, Access.public);
@@usage(LiteralWithInvalidChar, Usage.output);

@@access(`Contains.Invalid.Chars`, Access.public);
@@usage(`Contains.Invalid.Chars`, Usage.output);

@@access(HasCollidingNames, Access.public);
@@usage(HasCollidingNames, Usage.output);

@route("/colliding-options-param")
op collidingOptionsParam(@header("options") options: string): void;

@route("/avoid-dupe-headers-one")
op avoidDupeHeadersOne(): {
  @header("location") location: string;
};

@route("/avoid-dupe-headers-two")
op avoidDupeHeadersTwo(): {
  @header("Location") location: string;
};

@route("/literal-with-invalid-char")
op literalWithInvalidChar(@body body: LiteralWithInvalidChar): void;

@route("/with-optional-client-query-param")
op withOptionalClientQueryParam(...ExpandParameter): void;

@route("/various-exploded-query-params")
op variousExplodedQueryParams(...ExplodedQueryParams): void;

@route("/etag-header-parameter")
op etagHeaderParameter(@header etag: Azure.Core.eTag): void;

@@clientInitialization(MiscTests,
  {
    parameters: ExpandParameter,
  }
);

model SpreadWithEnum {
  name: string;
  color: Colors;
  index?: Indices;
  sides?: int32;
}

@route("/spread-params-with-enum")
op spreadParamWithEnum(...SpreadWithEnum): void;

alias GroupedHeaderParam = {
  @doc("The docs for the header param.")
  @header
  size: int32;
};

alias GroupedPathParam = {
  @doc("The docs for the path param.")
  @path
  color: Colors;
};

alias GroupedQueryParam = {
  @doc("The docs for the query param.")
  @query
  names: Array<string>;
};

@route("/param-group/{color}")
op paramGroup(
  ...GroupedHeaderParam,
  ...GroupedPathParam,
  ...GroupedQueryParam,
): void;

@doc("The grouped params.")
model GroupedParams {
  ...GroupedHeaderParam,
  ...GroupedPathParam,
  ...GroupedQueryParam,
}

op paramGroupCustomized(
  @doc("The inline param group docs.")
  params: GroupedParams
): void;

@@override(paramGroup,
  paramGroupCustomized,
);

model FixedInputs {
  @path name: string;
  @path segment: "constant";
  @query fixed: "fixed";
  @header("x-fixed") fixedHeader: Colors.blue;
  @query color: Colors;
  @query optionalFixed?: "optional";
  @query optionalColor?: Colors.blue;
  @header("x-optional-fixed") optionalHeader?: Colors.green;
}

@get
@route("/fixed/{segment}/{name}")
op fixedInputs(...FixedInputs): void;
op fixedInputsCustomized(inputs: FixedInputs): void;
@@override(fixedInputs, fixedInputsCustomized);

model OnlyFixedInputs {
  @query fixed: "fixed";
  @header("x-fixed") fixedHeader: Colors.blue;
}

@get
@route("/only-fixed")
op onlyFixedInputs(...OnlyFixedInputs): void;
op onlyFixedInputsCustomized(inputs: OnlyFixedInputs): void;
@@override(onlyFixedInputs, onlyFixedInputsCustomized);

model OptionalBodyInputs {
  @query name?: string;
  @query color?: Colors;
}

@get
@route("/optional-body-inputs")
op optionalBodyInputs(...OptionalBodyInputs): void;
@route("/optional-body-inputs-customized")
op optionalBodyInputsCustomized(inputs: OptionalBodyInputs): void;
@@override(optionalBodyInputs, optionalBodyInputsCustomized);

model SharedOptionalBody {
  inputs: OptionalBodyInputs;
}

@post
@route("/shared-optional-body")
op sharedOptionalBody(@body body: SharedOptionalBody): void;

model OptionalResponseInputs {
  @query name?: string;
  @query color?: Colors;
}

@get
@route("/optional-response-inputs")
op optionalResponseInputs(...OptionalResponseInputs): void;
@route("/optional-response-inputs-customized")
op optionalResponseInputsCustomized(inputs: OptionalResponseInputs): void;
@@override(optionalResponseInputs, optionalResponseInputsCustomized);

model SharedOptionalResponse {
  inputs: OptionalResponseInputs;
}

@get
@route("/shared-optional-response")
op sharedOptionalResponse(): SharedOptionalResponse;

@get
@route("/ungrouped-fixed/{segment}")
op ungroupedFixedInputs(
  @path segment: "constant",
  ...OnlyFixedInputs,
  @query optionalFixed?: "optional",
): void;

model FixedBody {
  name: string;
  fixed: "body";
  fixedEnum: Colors.blue;
  optionalFixed?: "optional";
}

@post
@route("/fixed-body")
op fixedBody(@body body: FixedBody): void;

@post
@route("/fixed-spread-body")
op fixedSpreadBody(...FixedBody): void;

@discriminator("kind")
model DiscriminatedBaseNoSubTypes {
  kind: string;
  name: string;
}

@get
@route("/discriminated-no-subtypes")
op getDiscriminatedNoSubTypes(): DiscriminatedBaseNoSubTypes;

@get
@route("/unions-with-cycles")
op getUnionsWithCycles(): ChatRequestMessage;

model ChatRequestUserMessage extends ChatRequestMessage {
  role: "derived";
  content: string | ChatMessageContentItem[];
}

@discriminator("role")
model ChatRequestMessage {
  role: string;
}

@discriminator("type")
model ChatMessageContentItem {
  type: string;
}

model ChatMessageTextContentItem extends ChatMessageContentItem {
  type: "text";
  text: string;
}

op withClientParams(
  @clientLocation(MiscTests)
  @header("count")
  count?: int32,

  @clientLocation(MiscTests)
  @query("shape")
  shape?: string,

  @Legacy.clientDefaultValue("v1")
  @clientLocation(MiscTests)
  @path("version")
  version?: string
): void;

op requiredPathParamNoEmptyCheck(
  @path("canBeEmpty")
  #suppress "@azure-tools/typespec-client-generator-core/client-option" "Allowing empty string for non-optional path parameter to support KeyVault scenarios, where empty key_version means latest version"
  @clientOption("minLength", 0, "rust")
  canBeEmpty: string
): void;

/**
 * ensures that clientName preserves the name instead of adding the "list" prefix
 */
@get
@list
@route("/find-the-widgets")
@clientName("findTheWidgets", "rust")
op findTheWidgets(): FoundWidgets;

model FoundWidgets {
  @pageItems
  pets: Widget[];

  @nextLink next?: url;
}

model Widget {
  name: string;
}

model ArrayOfTypeOne {
  @Xml.name("Items")
  items: TypeOne[];
}

model ArrayOfTypeTwo {
  @Xml.name("Items")
  items: TypeTwo[];
}

@Xml.name("Widget")
model TypeOne {
  name: string;
}

@Xml.name("Widget")
model TypeTwo {
  size: int32;
}

@get
@route("/get-array-of-type-one")
op getArrayOfTypeOne(): {
  @header contentType: "application/xml";
  @body body: ArrayOfTypeOne;
};

@get
@route("/get-array-of-type-two")
op getArrayOfTypeTwo(): {
  @header contentType: "application/xml";
  @body body: ArrayOfTypeTwo;
};

model BlobLayout {
  @Xml.name("Ranges")
  ranges: BlobLayoutRanges;

  @nextLink
  next?: url;
}

model BlobLayoutRanges {
  @pageItems
  @Xml.name("Range")
  @Xml.unwrapped
  range: BlobLayoutRange[];
}

model BlobLayoutRange {
  offset: int32;
}

@access(Access.internal)
@list
@get
@route("/blob-layout")
op listBlobLayout(): {
  @header contentType: "application/xml";
  @body body: BlobLayout;
};

@@access(BlobLayout, Access.internal);
@@access(BlobLayoutRanges, Access.internal);
@@access(BlobLayoutRange, Access.internal);
