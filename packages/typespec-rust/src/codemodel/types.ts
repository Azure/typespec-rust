/*---------------------------------------------------------------------------------------------
*  Copyright (c) Microsoft Corporation. All rights reserved.
*  Licensed under the MIT License. See License.txt in the project root for license information.
*--------------------------------------------------------------------------------------------*/

import { Crate, CrateDependency, ModuleContainer } from './crate.js';
import { ModelFieldCustomizations } from './customizations.js';

/** Docs contains the values used in doc comment generation. */
export interface Docs {
  /** the high level summary */
  summary?: string;

  /** detailed description */
  description?: string;
}

/** SdkType defines types used in generated code but do not directly participate in serde */
export type SdkType =  Arc | AsyncResponse | Box | ClientMethodOptions | ImplTrait | MarkerType | Option | PageIterator | Pager | PagerOptions | Poller | PollerOptions | RawResponse | RequestContent | Response | ResponseUnion | Result | Struct | TokenCredential | Unit;

/** WireType defines types that go across the wire */
export type WireType = Bytes | Decimal | DiscriminatedUnion | EncodedBytes | Enum | EnumValue | Etag | ExternalType | HashMap | JsonValue | Literal | Model | OffsetDateTime | RefBase | SafeInt | Scalar | Slice | StringSlice | StringType | UntaggedUnion | Url | Vector;

/** Type defines a type within the Rust type system */
export type Type = SdkType | WireType;

/** Kind contains the set of discriminator values for all types */
export type Kind = Type['kind'];

/** Arc is a std::sync::Arc<T> */
export interface Arc extends QualifiedType {
  kind: 'arc';

  /**
   * the generic type param
   * at present, only TokenCredential is supported
   */
  type: TokenCredential;
}

/** AsyncResponse is an azure_core::http::AsyncResponse<T> */
export interface AsyncResponse<T extends MarkerType | Unit = MarkerType | Unit> extends External {
  kind: 'asyncResponse';

  /** the generic type param */
  type: T;
}

/** Box is a Rust Box<T> */
export interface Box {
  kind: 'box';

  /** the type that's being boxed */
  type: WireType;
}

/** Bytes is a azure_core::Bytes type */
export interface Bytes extends External {
  kind: 'bytes';
}

/** ClientMethodOptions is a ClientMethodOptions<'a> from azure_core */
export interface ClientMethodOptions extends External {
  kind: 'clientMethodOptions';

  /** the lifetime annotation */
  lifetime: Lifetime;
}

/** Decimal is a rust_decimal::Decimal type */
export interface Decimal extends External {
  kind: 'decimal';

  /** indicates that the value is encoded/decoded as a string */
  stringEncoding: boolean;
}

/** BytesEncoding defines the possible types of base64-encoding. */
export type BytesEncoding = 'std' | 'url';

/** EncodedBytes is a Rust Vec<u8> that's base64-encoded. */
export interface EncodedBytes {
  kind: 'encodedBytes';

  /** indicates what kind of base64-encoding to use */
  encoding: BytesEncoding;

  /** indicates if this should be a slice instead of Vec */
  slice: boolean;
}

/** EnumType defines the possible underlying types for an Enum */
export type EnumType = 'f32' | 'f64' | 'i32' | 'i64' | 'String';

/** Enum is a Rust enum type. */
export interface Enum {
  kind: 'enum';

  /** the name of the enum type */
  name: string;

  /** any docs for the type */
  docs: Docs;

  /** indicates the visibility of the enum */
  visibility: Visibility;

  /** one or more values for the enum */
  values: Array<EnumValue>;

  /** indicates if the enum is extensible or not */
  extensible: boolean;

  /** the underlying type of the enum */
  type: EnumType;

  /** the module to which this enum belongs */
  module: ModuleContainer;
}

/** EnumValue is an enum value for a specific Enum */
export interface EnumValue {
  kind: 'enumValue';

  /** the name of the enum value */
  name: string;

  /** any docs for the value */
  docs: Docs;

  /** the enum to which this value belongs */
  type: Enum;

  /** the value used in SerDe operations */
  value: number | string;
}

/** DiscriminatedUnion is a Rust tagged enum type */
export interface DiscriminatedUnion {
  kind: 'discriminatedUnion';

  /** the name of the discriminated union */
  name: string;

  /** any docs for the type */
  docs: Docs;

  /** indicates the visibility of the type */
  visibility: Visibility;

  /** one or more members of the discriminated union */
  members: Array<DiscriminatedUnionMember>;

  /** discriminator property name */
  discriminant: string;

  /** the kind of discriminated union */
  unionKind?: DiscriminatedUnionKind;

  /** the module to which this discriminated union belongs */
  module: ModuleContainer;
}

/** DiscriminatedUnionKind contains the kinds of discriminated unions */
export type DiscriminatedUnionKind = DiscriminatedUnionBase | DiscriminatedUnionEnvelope | DiscriminatedUnionSealed;

/** DiscriminatedUnionMember is a tagged enum member for a specific DiscriminatedUnion */
export interface DiscriminatedUnionMember {
  kind: 'discriminatedUnionMember';

  /** any docs for the type */
  docs: Docs;

  /** the type of the discriminated union member */
  type: DiscriminatedUnion | Model;

  /** discriminator property value */
  discriminantValue: string;
}

/** DiscriminatedUnionBase indicates that the union has a polymorphic base type */
export interface DiscriminatedUnionBase {
  kind: 'discriminatedUnionBase';

  /** the model for the base type */
  baseType: Model;
}

/** DiscriminatedUnionEnvelope indicates that the data is wrapped in an envelope */
export interface DiscriminatedUnionEnvelope {
  kind: 'discriminatedUnionEnvelope';

  /** data envelope property name */
  envelopeName: string;
}

/** DiscriminatedUnionSealed indicates that the union doesn't revert to the base type for unknown discriminants. */
export interface DiscriminatedUnionSealed {
  kind: 'discriminatedUnionSealed';
}

/** Etag is an azure_core::Etag */
export interface Etag extends External {
  kind: 'Etag';
}

/** ExternalType is a type defined in a different crate */
export interface ExternalType extends External {
  kind: 'external';

  /** indicates if the type includes a lifetime annotation */
  lifetime?: Lifetime;
}

/**
 * HashMap is a Rust HashMap<K, V>
 * K is always a String
 */
export interface HashMap extends QualifiedType {
  kind: 'hashmap';

  /** the V generic type param */
  type: WireType;
}

/** ImplTrait is the Rust syntax for "a concrete type that implements this trait" */
export interface ImplTrait {
  kind: 'implTrait';

  /** the name of the trait */
  name: string;

  /** the type on which the trait is implemented */
  type: Type;
}

/** JsonValue is a raw JSON value */
export interface JsonValue extends External {
  kind: 'jsonValue';
}

/** Lifetime is a Rust lifetime name. */
export interface Lifetime {
  name: string;
}

/** Literal is a literal value (e.g. a string "foo") */
export interface Literal {
  kind: 'literal';

  /** the value's kind */
  valueKind: Scalar | StringType;

  /** the literal's value */
  value: boolean | number | string;
}

/**
 * MarkerType is a special response type for methods
 * that don't return a model but return typed headers
 */
export interface MarkerType {
  kind: 'marker';

  /** the name of the marker type */
  name: string;

  /** any docs for the marker type */
  docs: Docs;

  /** indicates the visibility of the marker type */
  visibility: Visibility;
}

/** ModelFieldType contains the types of model fields */
export type ModelFieldType = ModelField | ModelAdditionalProperties;

/** Model is a Rust struct that participates in serde */
export interface Model extends StructBase {
  kind: 'model';

  /** fields contains the fields within the struct */
  fields: Array<ModelFieldType>;

  /** the flags set for this model */
  flags: ModelFlags;

  /** the module to which this model belongs */
  module: ModuleContainer;

  /**
   * the name of the type over the wire if it's
   * different from the type's name.
   */
  xmlName?: string;
}

/** ModelAdditionalProperties is a field that contains unnamed key/value pairs */
export interface ModelAdditionalProperties extends StructFieldBase {
  kind: 'additionalProperties';

  /** the field's underlying type */
  type: Option<HashMap>;
}

/** ModelField is a field definition within a model */
export interface ModelField extends StructFieldBase {
  kind: 'modelField';

  /** the name of the field over the wire */
  serde: string;

  /** the flags set for this field */
  flags: ModelFieldFlags;

  /** indicates if the field is optional */
  optional: boolean;

  /** any customizations for this field. can be empty */
  customizations: Array<ModelFieldCustomizations>;

  /** contains XML-specific serde info */
  xmlKind?: XMLKind;
}

/** ModelFieldFlags contains bit flags describing field usage */
export enum ModelFieldFlags {
  Unspecified = 0,

  /** field contains the page of items in a paged response */
  PageItems = 1,

  /** deserialize an empty string as None for Option<String> */
  DeserializeEmptyStringAsNone = 2,

  /** field is the discriminator in a discriminated union */
  Discriminator = 4,

  /** field is read-only thus will never be serialized */
  ReadOnly = 8,
}

/** ModelFlags contains bit flags describing model usage */
export enum ModelFlags {
  Unspecified = 0,

  /** model is used as input to a method */
  Input = 1,

  /** model is used as output from a method */
  Output = 2,

  /** model is a sub-type in a polymorphic discriminated union */
  PolymorphicSubtype = 4,

  /** model is an error */
  Error = 8,

  /**
   * model is a pub(crate) helper for polymorphic base types.
   * this flag is mutually exclusive with all other flags.
   */
  PolymorphicBase = 16,
}

/** DateTimeEncoding is the wire format of the date/time */
export type DateTimeEncoding = 'rfc3339' | 'rfc3339-fixed-width' | 'rfc7231' | 'unix_time';

/** OffsetDateTime is a Rust time::OffsetDateTime type */
export interface OffsetDateTime extends External {
  kind: 'offsetDateTime';

  /** the encoding format */
  encoding: DateTimeEncoding;

  /** indicates that the value is in UTC format */
  utc: boolean;
}

/** OptionType defines the possible types for the generic type param in an Option<T> */
export type OptionType = Box | RequestContent | Struct | WireType;

/** Option is a Rust Option<T> */
export interface Option<T extends OptionType = OptionType> {
  kind: 'option';

  /**
   * the generic type param
   */
  type: T;
}

/** PageIterator is a PageIterator<T> from azure_core */
export interface PageIterator extends External {
  kind: 'pageIterator';

  /** the model containing the page of items */
  type: Response<Model, ModelPayloadFormatType> | ResponseUnion;

  /** the type of continuation used by the pager */
  continuation: PagerContinuationKind;
}

/** Pager is a Pager<T> from azure_core */
export interface Pager extends External {
  kind: 'pager';

  /** the model containing the page of items */
  type: Response<Model, ModelPayloadFormatType> | ResponseUnion;

  /** the type of continuation used by the pager */
  continuation: PagerContinuationKind;
}

/** PagerContinuationKind contains the kinds of paging continuations */
export type PagerContinuationKind = 'token' | 'nextLink';

/** PagerOptions is a PagerOptions<'a, C> from azure_core */
export interface PagerOptions extends External {
  kind: 'pagerOptions';

  /** the lifetime annotation */
  lifetime: Lifetime;

  /** the type of continuation used by the pager */
  continuation: PagerContinuationKind;
}

/** Poller is a Poller<T> from azure_core */
export interface Poller extends External {
  kind: 'poller';

  /** the model containing the result of a long-running-operation */
  resultType?: Response<WireType, ModelPayloadFormatType>;

  /** the model containing the status of a long-running-operation */
  type: Response<Model, ModelPayloadFormatType>;
}

/** PollerOptions is a PollerOptions<'a> from azure_core */
export interface PollerOptions extends External {
  kind: 'pollerOptions';

  /** the lifetime annotation */
  lifetime: Lifetime;
}

/** RawResponse is an azure_core::http::RawResponse */
export interface RawResponse extends External {
  kind: 'rawResponse';
}

/**
 * RefBase is the base type for Ref and is used to avoid
 * a circular dependency in RefType. callers will instantiate
 * instances of Ref.
 */
export interface RefBase {
  kind: 'ref';

  /** the underlying type */
  type: Option<WireType> | WireType;

  /** optional lifetime for struct field contexts */
  lifetime?: Lifetime;
}

/** RefType describes the possible types for Ref */
export type RefType = Exclude<WireType, Literal | RefBase> | Option<WireType>;

/** Ref is a reference to a type */
export interface Ref<T extends RefType = RefType> extends RefBase {
  /** the underlying type */
  type: T;
}

/** RequestContent is a Rust RequestContent<T> from azure_core */
export interface RequestContent<T extends WireType = WireType, Format extends PayloadFormatType = PayloadFormatType> extends External {
  kind: 'requestContent';

  /** the type of content sent in the request */
  content: T;

  /** the wire format of the request body */
  format: Format;
}

/** ResponseFormat is the format of the response body */
export type PayloadFormatType = 'BinaryFormat' | 'JsonFormat' | 'NoFormat' | 'XmlFormat';

/** ModelPayloadFormatType is a PayloadFormatType for modeled payloads (i.e. excludes binary and no-format) */
export type ModelPayloadFormatType = Exclude<PayloadFormatType, 'BinaryFormat' | 'NoFormat'>;

/** ResponseTypes defines the type constraint when creating a Response<T> */
export type ResponseTypes = MarkerType | Unit | WireType;

/** Response is a Rust Response<T, Format> from azure_core */
export interface Response<T extends ResponseTypes = ResponseTypes, Format extends PayloadFormatType = PayloadFormatType> extends External {
  kind: 'response';

  /** the type of content sent in the response */
  content: T;

  /** the wire format of the response body */
  format: Format;
}

/** A response discriminated by its HTTP success status code. */
export interface ResponseUnion {
  kind: 'responseUnion';

  /** the name of the response union */
  name: string;

  /** any docs for the type */
  docs: Docs;

  /** indicates the visibility of the type */
  visibility: Visibility;

  /** one or more distinct successful response shapes */
  variants: Array<ResponseUnionVariant>;

  /** the module containing the response union */
  module: ModuleContainer;
}

/** A successful response shape and the status codes that select it. */
export interface ResponseUnionVariant {
  /** the name of the variant */
  name: string;

  /** the successful status codes selecting the variant */
  statusCodes: Array<number>;

  /** indicates whether the response contains a body */
  hasBody: boolean;

  /** the wrapped response */
  response: AsyncResponse | Response;
}

/** ResultTypes defines the type constraint when creating a Result<T> */
export type ResultTypes = AsyncResponse | PageIterator | Pager | Poller | Response | ResponseUnion;

/** Result is a Rust Result<T> from azure_core */
export interface Result<T extends ResultTypes = ResultTypes> extends External {
  kind: 'result';

  /** the generic type param */
  type: T;
}

/** SafeInt is a serde_json::Number type */
export interface SafeInt extends External {
  kind: 'safeint';

  /** indicates that the value is encoded/decoded as a string */
  stringEncoding: boolean;
}

/** ScalarType defines the supported Rust scalar type names */
export type ScalarType = 'bool' | 'f32' | 'f64' | 'i8' | 'i16' | 'i32' | 'i64' | 'u8' | 'u16' | 'u32' | 'u64';

/** Scalar is a Rust scalar type */
export interface Scalar {
  kind: 'scalar';

  /** the type of scalar */
  type: ScalarType;

  /** indicates that the value is encoded/decoded as a string */
  stringEncoding: boolean;
}

/** Slice is a Rust slice i.e. [T] */
export interface Slice {
  kind: 'slice';

  /** the type of the slice */
  type: WireType;
}

/** StringSlice is a Rust string slice */
export interface StringSlice {
  kind: 'str';
}

/** StringType is a Rust string */
export interface StringType {
  kind: 'String';
}

/** Struct is a Rust struct type definition */
export interface Struct extends StructBase {
  kind: 'struct';

  /** fields contains the fields within the struct */
  fields: Array<StructField>;
}

/** StructField is a field definition within a struct */
export interface StructField extends StructFieldBase {
  // no additional fields at present
}

/** TokenCredential is an azure_core::TokenCredential parameter */
export interface TokenCredential extends External {
  kind: 'tokenCredential';

  /** the scopes to include for the credential */
  scopes: Array<string>;
}

/** Unit is the unit type (i.e. "()") */
export interface Unit {
  kind: 'unit';
}

/** UntaggedUnion is a Rust #[serde(untagged)] enum */
export interface UntaggedUnion {
  kind: 'untaggedUnion';

  /** the name of the untagged union */
  name: string;

  /** any docs for the type */
  docs: Docs;

  /** indicates the visibility of the type */
  visibility: Visibility;

  /** one or more variants in the untagged union */
  variants: Array<UntaggedUnionVariant>;

  /** the module to which this untagged union belongs */
  module: ModuleContainer;
}

/** UntaggedUnionVariant is one variant inside an UntaggedUnion */
export interface UntaggedUnionVariant {
  kind: 'untaggedUnionVariant';

  /** the Rust variant name (PascalCase) */
  name: string;

  /** any docs for the variant */
  docs: Docs;

  /** the type wrapped by this variant */
  type: WireType;
}

/** Url is an azure_core::Url type */
export interface Url extends External {
  kind: 'Url';
}

/**
 * Vector is a Rust Vec<T>
 * since Vec<T> is in the prelude set, it doesn't need to extend StdType
 */
export interface Vector {
  kind: 'Vec';

  /** the generic type param */
  type: WireType;
}

/** XMLKind contains info used for generating XML-specific serde */
export type XMLKind = 'attribute' | 'text' | 'unwrappedList';

///////////////////////////////////////////////////////////////////////////////////////////////////
// exported base types
///////////////////////////////////////////////////////////////////////////////////////////////////

/**
 * QualifiedType is a fully qualified type.
 * 
 * this is typically a type in the standard library that's not in the prelude set.
 */
export interface QualifiedType {
  /** the name of the type */
  name: string;

  /** the path to use to bring it into scope */
  path: string;
}

export class QualifiedType implements QualifiedType {
  constructor(name: string, path: string) {
    this.name = name;
    this.path = path;
  }
}

/** Visibility defines where something can be accessed. */
export type Visibility = 'pub' | 'pubCrate';

///////////////////////////////////////////////////////////////////////////////////////////////////
// base types
///////////////////////////////////////////////////////////////////////////////////////////////////

/**
 * External is a qualified type defined in a different crate
 * 
 * the value in path will be used to determine the crate name
 */
interface External extends QualifiedType {}

class External extends QualifiedType implements External {
  constructor(crate: Crate, name: string, path: string, features = new Array<string>) {
    super(name, path);
    let crateName = this.path;
    const pathSep = crateName.indexOf('::');
    if (pathSep > 0) {
      crateName = crateName.substring(0, pathSep);
    }
    if (crateName !== 'crate') {
      crate.addDependency(new CrateDependency(crateName, features));
    }
  }
}

/** base type for models and structs */
interface StructBase {
  kind: 'model' | 'struct';

  /** the name of the struct */
  name: string;

  /** any docs for the type */
  docs: Docs;

  /** indicates the visibility of the struct */
  visibility: Visibility;

  /** fields contains the fields within the struct */
  fields: Array<StructFieldBase>;

  /** indicates if the type includes a lifetime annotation */
  lifetime?: Lifetime;
}

/** base type for model and struct fields */
interface StructFieldBase {
  /** the name of the field */
  name: string;

  /** any docs for the field */
  docs: Docs;

  /** indicates the visibility of the struct field */
  visibility: Visibility;

  /** the field's underlying type */
  type: Type;

  /** the value to use when emitting a Default impl for the containing struct */
  defaultValue?: string;

  /** when set, a pub(crate) const with this name and value will be emitted for the containing struct, regardless of whether a Default impl is generated */
  defaultValueConstant?: { name: string; value: string };
}

class StructBase implements StructBase {
  constructor(kind: 'model' | 'struct', name: string, visibility: Visibility) {
    this.kind = kind;
    this.name = name;
    this.visibility = visibility;
    this.docs = {};
  }
}

class StructFieldBase implements StructFieldBase {
  constructor(name: string, visibility: Visibility, type: Type) {
    this.name = name;
    this.visibility = visibility;
    this.type = type;
    this.docs = {};
  }
}

///////////////////////////////////////////////////////////////////////////////////////////////////
///////////////////////////////////////////////////////////////////////////////////////////////////

export class Arc extends QualifiedType implements Arc {
  constructor(type: TokenCredential) {
    super('Arc', 'std::sync');
    this.kind = 'arc';
    this.type = type;
  }
}

export class AsyncResponse<T> extends External implements AsyncResponse<T> {
  constructor(crate: Crate, type: T) {
    super(crate, 'AsyncResponse', 'azure_core::http');
    this.kind = 'asyncResponse';
    this.type = type;
  }
}

export class Box implements Box {
  constructor(type: WireType) {
    this.kind = 'box';
    this.type = type;
  }
}

export class Bytes extends External implements Bytes {
  constructor(crate: Crate) {
    super(crate, 'Bytes', 'azure_core');
    this.kind = 'bytes';
  }
}

export class ClientMethodOptions extends External implements ClientMethodOptions {
  constructor(crate: Crate, lifetime: Lifetime) {
    super(crate, 'ClientMethodOptions', 'azure_core::http');
    this.kind = 'clientMethodOptions';
    this.lifetime = lifetime;
  }
}

export class Decimal extends External implements Decimal {
  constructor(crate: Crate, stringEncoding: boolean) {
    super(crate, 'Decimal', 'rust_decimal', !stringEncoding ? ['serde-with-float'] : undefined);
    this.kind = 'decimal';
    this.stringEncoding = stringEncoding;
  }
}

export class EncodedBytes implements EncodedBytes {
  constructor(encoding: BytesEncoding, slice: boolean) {
    this.kind = 'encodedBytes';
    this.encoding = encoding;
    this.slice = slice;
  }
}

export class Enum implements Enum {
  constructor(name: string, visibility: Visibility, extensible: boolean, type: EnumType, module: ModuleContainer) {
    this.kind = 'enum';
    this.name = name;
    this.visibility = visibility;
    this.values = new Array<EnumValue>();
    this.extensible = extensible;
    this.type = type;
    this.module = module;
    this.docs = {};
  }
}

export class EnumValue implements EnumValue {
  constructor(name: string, type: Enum, value: number | string) {
    this.kind = 'enumValue';
    this.name = name;
    this.type = type;
    this.value = value;
    this.docs = {};
  }
}

export class Etag extends External implements Etag {
  constructor(crate: Crate) {
    super(crate, 'Etag', 'azure_core::http');
    this.kind = 'Etag';
  }
}

export class ExternalType extends External implements ExternalType {
  constructor(crate: Crate, name: string, path: string) {
    super(crate, name, path);
    this.kind = 'external';
  }
}

export class HashMap extends QualifiedType implements HashMap {
  constructor(type: WireType) {
    super('HashMap', 'std::collections');
    this.kind = 'hashmap';
    this.type = type;
  }
}

export class ImplTrait implements ImplTrait {
  constructor(name: string, type: Type) {
    this.kind = 'implTrait';
    this.name = name;
    this.type = type;
  }
}

export class JsonValue extends External implements JsonValue {
  constructor(crate: Crate) {
    super(crate, 'Value', 'azure_core');
    this.kind = 'jsonValue';
  }
}

export class Lifetime implements Lifetime {
  constructor(name: string) {
    this.name = `'${name}`;
  }
}

export class Literal implements Literal {
  constructor(valueKind: Scalar | StringType, value: boolean | number | string) {
    this.kind = 'literal';
    this.valueKind = valueKind;
    this.value = value;
  }
}

export class MarkerType implements MarkerType {
  constructor(name: string, visibility: Visibility) {
    this.kind = 'marker';
    this.name = name;
    this.docs = {};
    this.visibility = visibility;
  }
}

export class DiscriminatedUnion implements DiscriminatedUnion {
  constructor(name: string, visibility: Visibility, discriminant: string, module: ModuleContainer) {
    this.kind = 'discriminatedUnion';
    this.name = name;
    this.visibility = visibility;
    this.members = new Array<DiscriminatedUnionMember>();
    this.discriminant = discriminant;
    this.module = module;
    this.docs = {};
  }
}

export class DiscriminatedUnionBase implements DiscriminatedUnionBase {
  constructor(baseType: Model) {
    this.kind = 'discriminatedUnionBase';
    this.baseType = baseType;
  }
}

export class DiscriminatedUnionEnvelope implements DiscriminatedUnionEnvelope {
  constructor(envelopeName: string) {
    this.kind = 'discriminatedUnionEnvelope';
    this.envelopeName = envelopeName;
  }
}

export class DiscriminatedUnionMember implements DiscriminatedUnionMember {
  constructor(type: DiscriminatedUnion | Model, discriminantValue: string) {
    this.kind = 'discriminatedUnionMember';
    this.type = type;
    this.discriminantValue = discriminantValue;
    this.docs = {};
  }
}

export class DiscriminatedUnionSealed implements DiscriminatedUnionSealed {
  constructor() {
    this.kind = 'discriminatedUnionSealed';
  }
}

export class UntaggedUnion implements UntaggedUnion {
  constructor(name: string, visibility: Visibility, module: ModuleContainer) {
    this.kind = 'untaggedUnion';
    this.name = name;
    this.visibility = visibility;
    this.variants = new Array<UntaggedUnionVariant>();
    this.module = module;
    this.docs = {};
  }
}

export class UntaggedUnionVariant implements UntaggedUnionVariant {
  constructor(name: string, type: WireType) {
    this.kind = 'untaggedUnionVariant';
    this.name = name;
    this.type = type;
    this.docs = {};
  }
}

export class Model extends StructBase implements Model {
  constructor(name: string, visibility: Visibility, flags: ModelFlags, module: ModuleContainer) {
    super('model', name, visibility);
    this.fields = new Array<ModelFieldType>();
    this.flags = flags;
    this.module = module;
  }
}

export class ModelAdditionalProperties extends StructFieldBase implements ModelAdditionalProperties {
  constructor(name: string, visibility: Visibility, type: Option<HashMap>) {
    super(name, visibility, type);
    this.kind = 'additionalProperties';
  }
}

export class ModelField extends StructFieldBase implements ModelField {
  constructor(name: string, serde: string, visibility: Visibility, type: Type, optional: boolean) {
    super(name, visibility, type);
    this.kind = 'modelField';
    this.flags = ModelFieldFlags.Unspecified;
    this.optional = optional;
    this.serde = serde;
    this.customizations = new Array<ModelFieldCustomizations>;
  }
}

export class OffsetDateTime extends External implements OffsetDateTime {
  constructor(crate: Crate, encoding: DateTimeEncoding, utc: boolean) {
    super(crate, 'OffsetDateTime', 'azure_core::time');
    this.kind = 'offsetDateTime';
    this.encoding = encoding;
    this.utc = utc;
  }
}

export class Option<T> implements Option<T> {
  constructor(type: T) {
    this.kind = 'option';
    this.type = type;
  }
}

export class PageIterator extends External implements PageIterator {
  constructor(crate: Crate, type: Response<Model, ModelPayloadFormatType> | ResponseUnion, continuation: PagerContinuationKind) {
    super(crate, 'PageIterator', 'azure_core::http');
    this.kind = 'pageIterator';
    this.type = type;
    this.continuation = continuation;
  }
}

export class Pager extends External implements Pager {
  constructor(crate: Crate, type: Response<Model, ModelPayloadFormatType> | ResponseUnion, continuation: PagerContinuationKind) {
    super(crate, 'Pager', 'azure_core::http');
    this.kind = 'pager';
    this.type = type;
    this.continuation = continuation;
  }
}

export class PagerOptions extends External implements PagerOptions {
  constructor(crate: Crate, lifetime: Lifetime, continuation: PagerContinuationKind) {
    super(crate, 'PagerOptions', 'azure_core::http::pager');
    this.kind = 'pagerOptions';
    this.lifetime = lifetime;
    this.continuation = continuation;
  }
}

export class Poller extends External implements Poller {
  constructor(crate: Crate, statusType: Response<Model, ModelPayloadFormatType>) {
    super(crate, 'Poller', 'azure_core::http');
    this.kind = 'poller';
    this.type = statusType;
  }
}

export class PollerOptions extends External implements PollerOptions {
  constructor(crate: Crate, lifetime: Lifetime) {
    super(crate, 'PollerOptions', crate.type === 'azure-arm' ? 'azure_core::http::poller::resource_manager' : 'azure_core::http::poller');
    this.kind = 'pollerOptions';
    this.lifetime = lifetime;
  }
}

export class RawResponse extends External {
  constructor(crate: Crate) {
    super(crate, 'RawResponse', 'azure_core::http');
    this.kind = 'rawResponse';
  }
}

export class Ref<T> implements Ref<T> {
  constructor(type: T) {
    this.kind = 'ref';
    this.type = type;
  }
}

export class RequestContent<T, Format> extends External implements RequestContent<T, Format> {
  constructor(crate: Crate, content: T, format: Format) {
    super(crate, 'RequestContent', 'azure_core::http');
    this.kind = 'requestContent';
    this.content = content;
    this.format = format;
  }
}

export class Response<T, Format> extends External implements Response<T, Format> {
  constructor(crate: Crate, content: T, format: Format) {
    super(crate, 'Response', 'azure_core::http');
    this.kind = 'response';
    this.content = content;
    this.format = format;
  }
}

export class ResponseUnion implements ResponseUnion {
  constructor(name: string, visibility: Visibility, module: ModuleContainer) {
    this.kind = 'responseUnion';
    this.name = name;
    this.visibility = visibility;
    this.module = module;
    this.docs = {};
    this.variants = new Array<ResponseUnionVariant>();
  }
}

export class Result<T> extends External implements Result<T> {
  constructor(crate: Crate, type: T) {
    super(crate, 'Result', 'azure_core');
    this.kind = 'result';
    this.type = type;
  }
}

export class SafeInt extends External implements SafeInt {
  constructor(crate: Crate, stringEncoding: boolean) {
    super(crate, 'Number', 'serde_json');
    this.kind = 'safeint';
    this.stringEncoding = stringEncoding;
  }
}

export class Scalar implements Scalar {
  constructor(type: ScalarType, stringEncoding: boolean) {
    this.kind = 'scalar';
    this.type = type;
    this.stringEncoding = stringEncoding;
  }
}

export class Slice implements Slice {
  constructor(type: WireType) {
    this.kind = 'slice';
    this.type = type;
  }
}

export class StringSlice implements StringSlice {
  constructor() {
    this.kind = 'str';
  }
}

export class StringType implements StringType {
  constructor() {
    this.kind = 'String';
  }
}

export class Struct extends StructBase implements Struct {
  constructor(name: string, visibility: Visibility) {
    super('struct', name, visibility);
    this.fields = new Array<StructField>();
  }
}

export class StructField extends StructFieldBase implements StructField {
  constructor(name: string, visibility: Visibility, type: Type) {
    super(name, visibility, type);
  }
}

export class TokenCredential extends External implements TokenCredential {
  constructor(crate: Crate, scopes: Array<string>) {
    super(crate, 'TokenCredential', 'azure_core::credentials');
    this.kind = 'tokenCredential';
    this.scopes = scopes;
  }
}

export class Unit implements Unit {
  constructor() {
    this.kind = 'unit';
  }
}

export class Url extends External implements Url {
  constructor(crate: Crate) {
    super(crate, 'Url', 'azure_core::http');
    this.kind = 'Url';
  }
}

export class Vector implements Vector {
  constructor(type: WireType) {
    this.kind = 'Vec';
    this.type = type;
  }
}
