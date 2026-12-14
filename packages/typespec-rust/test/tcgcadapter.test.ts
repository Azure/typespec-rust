/*---------------------------------------------------------------------------------------------
*  Copyright (c) Microsoft Corporation. All rights reserved.
*  Licensed under the MIT License. See License.txt in the project root for license information.
*--------------------------------------------------------------------------------------------*/

// cspell:disable

import * as rust from '../src/codemodel/index.js';
import * as helpers from '../src/tcgcadapter/helpers.js';
import { Adapter, formatVisibility } from '../src/tcgcadapter/adapter.js';
import { CodeGenerator } from '../src/codegen/codeGenerator.js';
import { RustEmitterOptions } from '../src/lib.js';
import { compile, NodeHost } from '@typespec/compiler';
import { createPerfReporter } from '@typespec/compiler/utils';
import * as naming from '../src/tcgcadapter/naming.js';
import { Visibility } from '@typespec/http';
import { deepEqual, strictEqual } from 'assert';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

describe('external response body headers', () => {
  it.each([
    { methodName: 'external_response', typeName: 'Duration', traitName: 'DurationXmlResponseHeaders', format: ', XmlFormat', importPath: 'time', internalType: false },
    { methodName: 'external_json_response', typeName: 'Duration', traitName: 'DurationHeaders', format: '', importPath: 'time', internalType: false },
    { methodName: 'duration_xml_response', typeName: 'DurationXml', traitName: 'DurationXmlHeaders', format: '', importPath: 'alternate_types::models', internalType: true },
    { methodName: 'handwritten_response', typeName: 'HandWrittenType', traitName: 'HandWrittenTypeHeaders', format: '', importPath: 'alternate_types::models', internalType: false },
    { methodName: 'root_handwritten_response', typeName: 'RootHandWrittenType', traitName: 'RootHandWrittenTypeHeaders', format: '', importPath: 'alternate_types', internalType: false },
    { methodName: 'root_handwritten_xml_response', typeName: 'RootHandWrittenType', traitName: 'RootHandWrittenTypeXmlHeaders', format: ', XmlFormat', importPath: 'alternate_types', internalType: false },
  ])('generates accessors on $methodName response types', async ({ methodName, typeName, traitName, format, importPath, internalType }) => {
    const program = await compile(NodeHost, resolve('test/tsp/AlternateTypes/main.tsp'), { noEmit: true });
    expect(program.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const adapter = await Adapter.create({
      program,
      options: {
        'crate-name': 'alternate_types',
        'omit-constructors': false,
        'overwrite-cargo-toml': false,
        'overwrite-lib-rs': false,
        'emit-error-traits': false,
      },
      emitterOutputDir: '',
      perf: createPerfReporter(),
    });
    const crate = adapter.tcgcToCrate();
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === methodName)!;
    if (method.kind !== 'async') {
      throw new Error('expected async method');
    }
    expect(method.responseHeaders?.name).toBe(traitName);
    expect(method.responseHeaders?.implFor).toBe(method.returns.type);
    expect(method.responseHeaders?.headers.map(header => header.name)).toEqual(['effective_request_priority']);
    const files = new CodeGenerator(crate).emitContent();
    const headers = files.find(file => file.name.endsWith('models/header_traits.rs'))!.content;
    expect(headers).toContain(`impl ${traitName} for Response<${typeName}${format}>`);
    expect(headers).toContain('HeaderName::from_static("x-ms-request-priority")');
    expect(headers).toContain('fn effective_request_priority(&self) -> Result<Option<String>>');
    if (methodName === 'duration_xml_response') {
      expect(headers).toContain(`/// use ${importPath}::{${typeName}, ${traitName}};`);
    } else {
      expect(headers).toContain(`/// use ${importPath}::${typeName};`);
      expect(headers).toContain(`/// use alternate_types::models::${traitName};`);
    }
    if (!internalType) {
      expect(headers).not.toContain(`models::{${typeName},`);
    }
    expect(files.some(file => new RegExp(`struct\\s+${typeName}\\b`).test(file.content))).toBe(!!internalType);
  });

  it.each([false, true])('disambiguates qualified types in all header scopes when reserved=%s', async reserved => {
    const program = await compile(NodeHost, resolve('test/tsp/AlternateTypes/main.tsp'), { noEmit: true });
    expect(program.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const adapter = await Adapter.create({
      program,
      options: {
        'crate-name': 'alternate_types',
        'omit-constructors': false,
        'overwrite-cargo-toml': false,
        'overwrite-lib-rs': false,
        'emit-error-traits': false,
      },
      emitterOutputDir: '',
      perf: createPerfReporter(),
    });
    const crate = adapter.tcgcToCrate();
    const client = crate.clients[0];
    const original = client.methods.find(method => method.name === 'external_json_response')!;
    if (original.kind !== 'async' || !original.responseHeaders) {
      throw new Error('expected async method with response headers');
    }

    const external = new rust.ExternalType(crate, 'Duration', 'std::time');
    const response = new rust.Response(crate, external, 'JsonFormat');
    const trait = new rust.ResponseHeadersTrait('DurationHeaders', response, '', 'pub', crate);
    client.methods.push({ ...original, name: 'std_json_response', responseHeaders: trait });
    if (reserved) {
      const method = client.methods.find(method => method.name === 'handwritten_response')!;
      if (method.kind !== 'async' || !method.responseHeaders) {
        throw new Error('expected async method with response headers');
      }
      method.responseHeaders.name = 'TimeDurationHeaders';
    }

    adapter['disambiguateResponseTypeNames']();
    expect(trait.name).toBe('StdTimeDurationHeaders');
    expect(original.responseHeaders.name).toBe(reserved ? 'TimeDurationJsonHeaders' : 'TimeDurationHeaders');
    expect(external.name).toBe('Duration');
    expect(external.path).toBe('std::time');
    const files = new CodeGenerator(crate).emitContent();
    const headers = files.find(file => file.name.endsWith('models/header_traits.rs'))!.content;
    const sealed = headers.slice(headers.indexOf('mod private'));
    for (const [path, alias, traitName] of [
      ['std::time', 'StdTimeDuration', trait.name],
      ['time', 'TimeDuration', original.responseHeaders.name],
    ]) {
      expect(headers).toContain(`use ${path}::Duration as ${alias};`);
      expect(sealed).toContain(`use ${path}::Duration as ${alias};`);
      expect(headers).toContain(`impl ${traitName} for Response<${alias}>`);
      expect(headers).toContain(`impl Sealed for Response<${alias}>`);
      expect(headers).toContain(`/// use ${path}::Duration as ${alias};`);
      expect(headers).toContain(`///     let response: Response<${alias}>`);
    }
    expect(headers).toContain('impl Sealed for Response<TimeDuration, XmlFormat>');
    expect(headers).not.toContain('impl Sealed for Response<Duration>');
    const clients = files.filter(file => file.name.includes('/clients/')).map(file => file.content).join('\n');
    expect(clients).toContain('/// use std::time::Duration as StdTimeDuration;');
    expect(clients).toContain('///     let response: Response<StdTimeDuration>');
  });

  it('keeps generated model names and qualifies colliding external header targets', async () => {
    const program = await compile(NodeHost, resolve('test/tsp/AlternateTypes/main.tsp'), { noEmit: true });
    const adapter = await Adapter.create({
      program,
      options: {
        'crate-name': 'alternate_types',
        'omit-constructors': false,
        'overwrite-cargo-toml': false,
        'overwrite-lib-rs': false,
        'emit-error-traits': false,
      },
      emitterOutputDir: '',
      perf: createPerfReporter(),
    });
    const crate = adapter.tcgcToCrate();
    const client = crate.clients[0];
    const method = client.methods.find(method => method.name === 'duration_xml_response')!;
    if (method.kind !== 'async' || !method.responseHeaders) {
      throw new Error('expected async method with response headers');
    }
    const model = crate.models.find(type => type.name === 'DurationXml')!;
    const target = { ...model, name: 'Duration' };
    crate.models.push(target, { ...model, name: 'TimeDuration' });
    const response = new rust.Response(crate, target, 'JsonFormat');
    const trait = new rust.ResponseHeadersTrait('DurationHeaders', response, '', 'pub', crate);
    trait.headers = method.responseHeaders.headers;
    client.methods.push({ ...method, name: 'generated_duration_response', responseHeaders: trait });
    adapter['disambiguateResponseTypeNames']();
    expect(target.name).toBe('Duration');
    const headers = new CodeGenerator(crate).emitContent().find(file => file.name.endsWith('models/header_traits.rs'))!.content;
    expect(headers).toContain('use time::Duration as TimeDuration0;');
    expect(headers).toContain('impl DurationHeaders for Response<Duration>');
    expect(headers).toContain('impl TimeDuration0Headers for Response<TimeDuration0>');
    expect(headers).toContain('impl Sealed for Response<Duration>');
    expect(headers).toContain('impl Sealed for Response<TimeDuration0>');
    expect(headers).toContain('/// use time::Duration as TimeDuration0;');
    expect(headers).toContain('///     let response: Response<TimeDuration0>');
  });
});

describe('status-code response unions', () => {
  let crate: rust.Crate;
  let files: ReturnType<CodeGenerator['emitContent']>;

  beforeAll(async () => {
    const program = await compile(NodeHost, resolve('test/tsp/MiscTests/main.tsp'), { noEmit: true });
    expect(program.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const options: RustEmitterOptions = {
      'crate-name': 'misc_tests',
      'omit-constructors': false,
      'overwrite-cargo-toml': false,
      'overwrite-lib-rs': false,
      'temp-omit-doc-links': false,
      'emit-error-traits': false,
    };
    const adapter = await Adapter.create({ program, options, emitterOutputDir: '', perf: createPerfReporter() });
    crate = adapter.tcgcToCrate();
    files = new CodeGenerator(crate).emitContent();
  });

  it('adapts ordinary responses by status and preserves response headers', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'get_widget');
    if (!method || method.kind === 'clientaccessor' || method.returns.kind !== 'result') {
      throw new Error('expected ordinary response method');
    }
    expect(method.returns.type.kind).toBe('responseUnion');
    const client = files.find(file => file.name.endsWith('clients/misc_tests_client.rs'))?.content ?? '';
    expect(client).toContain('200 => MiscTestsClientGetWidgetResult_0::Ok(rsp.into())');
    expect(client).toContain('204 => MiscTestsClientGetWidgetResult_0::NoContent(rsp.into())');
    const unions = files.find(file => file.name.endsWith('models/unions.rs'))?.content ?? '';
    expect(unions).toContain('impl MiscTestsClientGetWidgetResult_0');
    expect(unions).toContain('pub fn status(&self) -> StatusCode');
    const headers = files.find(file => file.name.endsWith('models/header_traits.rs'))?.content ?? '';
    expect(headers).toContain('impl MiscTestsClientGetWidgetResult_0Headers for MiscTestsClientGetWidgetResult_0');
    expect(headers).toContain('self.headers()');
  });

  it('completes bodyless pageable responses before body deserialization', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'list_widgets');
    if (!method || method.kind === 'clientaccessor' || method.returns.kind !== 'result') {
      throw new Error('expected pageable method');
    }
    expect(method.kind).toBe('pageable');
    expect(method.returns.type.kind).toBe('pager');
    if (method.returns.type.kind !== 'pager') {
      throw new Error('expected pageable result');
    }
    expect(method.returns.type.type.kind).toBe('responseUnion');
    const client = files.find(file => file.name.endsWith('clients/misc_tests_client.rs'))?.content ?? '';
    const body = client.slice(client.indexOf('pub fn list_widgets('));
    expect(body).toContain('Ok(ItemIterator::new(');
    const noContent = body.indexOf('PagerResult::Done { response: MiscTestsClientListWidgetsResult::NoContent');
    const deserialize = body.indexOf('json::from_json');
    expect(noContent).toBeGreaterThanOrEqual(0);
    expect(deserialize).toBeGreaterThan(noContent);
    const unions = files.find(file => file.name.endsWith('models/unions.rs'))?.content ?? '';
    expect(unions).toContain('impl Page for MiscTestsClientListWidgetsResult');
  });

  it('keeps same-shape multi-status responses on the existing response type', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'get_same_shape');
    if (!method || method.kind === 'clientaccessor' || method.returns.kind !== 'result') {
      throw new Error('expected same-shape response method');
    }
    expect(method.returns.type.kind).toBe('response');
    expect(method.statusCodes).toEqual([200, 206]);
  });

  it('retains the declared format of each status and diagnoses incompatible model formats', async () => {
    const program = await compile(NodeHost, resolve('test/tsp/MiscTests/response-formats.tsp'), { noEmit: true });
    expect(program.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const adapter = await Adapter.create({
      program,
      options: {
        'crate-name': 'response_formats',
        'omit-constructors': false,
        'overwrite-cargo-toml': false,
        'overwrite-lib-rs': false,
        'emit-error-traits': false,
      },
      emitterOutputDir: '',
      perf: createPerfReporter(),
    });
    const crate = adapter.tcgcToCrate();
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'get_widget');
    if (!method || method.kind !== 'async' || method.returns.type.kind !== 'responseUnion') {
      throw new Error('expected response union');
    }
    expect(method.returns.type.variants.map(variant => ({
      statusCodes: variant.statusCodes,
      format: variant.response.kind === 'response' ? variant.response.format : undefined,
    }))).toEqual([
      { statusCodes: [200], format: 'JsonFormat' },
      { statusCodes: [201], format: 'XmlFormat' },
    ]);
    expect(() => new CodeGenerator(crate)).toThrow('model Widget cannot be used with both JSON and XML body formats');
    try {
      new CodeGenerator(crate);
    } catch (error) {
      expect(error).toMatchObject({ code: 'UnsupportedTsp' });
    }

    for (const client of crate.clients) {
      client.methods = client.methods.filter(candidate => candidate !== method);
    }
    const files = new CodeGenerator(crate).emitContent();
    const unions = files.find(file => file.name.endsWith('models/unions.rs'))?.content ?? '';
    expect(unions).toContain('Ok(Response<Widget>)');
    expect(unions).toContain('Created(Response<XmlWidget, XmlFormat>)');
    const client = files.find(file => file.name.endsWith('clients/response_formats_client.rs'))?.content ?? '';
    expect(client).toContain('200 => ResponseFormatsClientGetDifferentWidgetsResult::Ok(rsp.into())');
    expect(client).toContain('201 => ResponseFormatsClientGetDifferentWidgetsResult::Created(rsp.into())');
  });

  it('discriminates distinct body-bearing response shapes by status', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'get_different_shapes');
    if (!method || method.kind === 'clientaccessor' || method.returns.kind !== 'result') {
      throw new Error('expected distinct-shape response method');
    }
    expect(method.returns.type.kind).toBe('responseUnion');
    const client = files.find(file => file.name.endsWith('clients/misc_tests_client.rs'))?.content ?? '';
    expect(client).toContain('201 => MiscTestsClientGetDifferentShapesResult_0::Created(rsp.into())');
    expect(client).toContain('200 => MiscTestsClientGetDifferentShapesResult_0::Ok(rsp.into())');
  });

  it.each([
    ['Untagged', 'WidgetOrCount', 'TextOrFlag'],
    ['Discriminated', 'ChatRequestMessage', 'WidgetJob'],
  ])('keeps distinct named %s union payloads in separate status variants', (operation, ok, created) => {
    const unions = files.find(file => file.name.endsWith('models/unions.rs'))?.content ?? '';
    const result = unions.split(`enum MiscTestsClientGet${operation}ShapesResult {`)[1]?.split('\n}')[0];
    expect(result).toContain(`Ok(Response<${ok}>)`);
    expect(result).toContain(`Created(Response<${created}>)`);
    expect(result).toContain('NoContent(Response<(), NoFormat>)');
  });

  it('preserves authored models when response enum, marker, and header trait names collide', () => {
    const models = files.find(file => file.name.endsWith('models/models.rs'))?.content ?? '';
    expect(models).toContain('struct MiscTestsClientGetDifferentShapesResult {');
    expect(models).toContain('struct MiscTestsClientGetEmptyResult {');
    expect(models).toContain('struct MiscTestsClientGetWidgetResultHeaders {');
    expect(models).toContain('struct MiscTestsClientGetEmptyResult_0;');
    const unions = files.find(file => file.name.endsWith('models/unions.rs'))?.content ?? '';
    expect(unions).toContain('enum MiscTestsClientGetDifferentShapesResult_0');
    expect(unions).toContain('Created(Response<MiscTestsClientGetDifferentShapesResult>)');
    const headers = files.find(file => file.name.endsWith('models/header_traits.rs'))?.content ?? '';
    expect(headers).toContain('impl MiscTestsClientGetWidgetResultHeaders_0 for Response<MiscTestsClientGetWidgetResult>');
    expect(headers).toContain('impl MiscTestsClientGetEmptyResult_0Headers for Response<MiscTestsClientGetEmptyResult_0, NoFormat>');
  });
});

describe('response header trait names', () => {
  it.each([false, true])('prefers an authored type name to a format suffix (reverse order: %s)', reverse => {
    const crate = new rust.Crate('test_crate', '0.1.0', 'data-plane');
    const duration = new rust.Model('Duration', 'pub', rust.ModelFlags.Output, crate);
    const durationXml = new rust.Model('DurationXml', 'pub', rust.ModelFlags.Output, crate);
    const headerTrait = (model: rust.Model, format: rust.ModelPayloadFormatType) =>
      new rust.ResponseHeadersTrait('', new rust.Response(crate, model, format), '', 'pub', crate);
    const xmlTrait = headerTrait(duration, 'XmlFormat');
    const jsonTrait = headerTrait(duration, 'JsonFormat');
    const duplicateTrait = headerTrait(duration, 'JsonFormat');
    const durationXmlTrait = headerTrait(durationXml, 'JsonFormat');
    const traits = [xmlTrait, jsonTrait, duplicateTrait, durationXmlTrait];

    naming.assignResponseHeaderTraitNames(reverse ? traits.reverse() : traits, [duration.name, durationXml.name]);

    expect(durationXmlTrait.name).toBe('DurationXmlHeaders');
    expect(xmlTrait.name).toBe('DurationXmlResponseHeaders');
    expect(jsonTrait.name).toBe('DurationHeaders');
    expect(duplicateTrait.name).toBe(jsonTrait.name);
  });
});

describe('operation status response sources', () => {
  let crate: rust.Crate;
  let createAdapter: () => Promise<Adapter>;
  beforeAll(async () => {
    const program = await compile(NodeHost, resolve('test/tsp/lro-status/main.tsp'), { noEmit: true });
    expect(program.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const options: RustEmitterOptions = {
      'crate-name': 'lro_status',
      'omit-constructors': false,
      'overwrite-cargo-toml': false,
      'overwrite-lib-rs': false,
      'temp-omit-doc-links': false,
      'emit-error-traits': false,
    };
    createAdapter = () => Adapter.create({ program, options, emitterOutputDir: '', perf: createPerfReporter() });
    const adapter = await createAdapter();
    crate = adapter.tcgcToCrate();
  });

  it('does not interpret an unrelated resource status as operation status', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'begin_status_flow');
    expect(method?.kind).toBe('lro');
    if (method?.kind !== 'lro') {
      throw new Error('expected LRO');
    }
    expect(method.polling?.initial).toEqual({ kind: 'resource' });
  });

  it('recognizes the actual monitor when returned by the initial operation', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'begin_monitor');
    expect(method?.kind).toBe('lro');
    if (method?.kind !== 'lro') {
      throw new Error('expected LRO');
    }
    expect(method.polling?.initial).toBeUndefined();
    const content = new CodeGenerator(crate).emitContent().find(file => file.name.endsWith('clients/lro_status_test_snapshots_client.rs'))!.content;
    expect(content).not.toContain('struct OperationStatus');
    expect(content).toContain('struct LroStatusTestSnapshotsClientBeginMonitorMonitor');
    expect(content).toContain('invalid long-running operation status monitor');
    expect(content).toContain('PollerStatus::from(v.as_ref())');
    expect(content).not.toContain('status_from_response');
    expect(content).toContain('PollerStatus::Failed | PollerStatus::Canceled');
    expect(content).toContain('_ => PollerResult::InProgress');
    expect(content).not.toContain('serde_json');
    expect(content).not.toContain('std::borrow::Cow');
    expect(content).not.toContain('#[serde(rename = "status")]');
  });

  it('does not classify a historical operation record as the enclosing resource monitor', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'begin_status_flow');
    if (method?.kind !== 'lro' || method.polling?.termination.kind !== 'model-property') {
      throw new Error('expected LRO metadata');
    }
    expect(method.polling.initial).toEqual({ kind: 'resource' });
    expect(method.polling.link).toEqual({ kind: 'header', name: 'operation-location' });
    expect(method.polling.termination.source.path.map(field => field.name)).toEqual(['status']);
  });

  it('omits helper and phase selection when the declared monitor is already minimal', () => {
    const content = new CodeGenerator(crate).emitContent().find(file => file.name.endsWith('clients/lro_status_test_snapshots_client.rs'))!.content;
    const method = content.slice(content.indexOf('pub fn begin_minimal('), content.indexOf('pub fn begin_mixed('));
    expect(method).not.toContain('matches!(&poller_state');
    expect(method).not.toContain('struct ');
    expect(method).toContain('body.json().map_err');
    expect(method).toContain('missing an operation status');
  });

  it('specializes the Azure-AsyncOperation POST guard without applying it to PUT monitors', () => {
    const methods = crate.clients.flatMap(client => client.methods);
    const action = methods.find(method => method.name === 'begin_async_action');
    const monitor = methods.find(method => method.name === 'begin_async_monitor');
    if (action?.kind !== 'lro' || monitor?.kind !== 'lro') {
      throw new Error('expected LRO metadata');
    }
    expect(action.polling?.link).toEqual({ kind: 'header', name: 'azure-asyncoperation' });
    expect(action.polling?.initial).toEqual({ kind: 'resource' });
    expect(monitor.polling?.initial).toBeUndefined();
  });

  it('uses HTTP termination without a JSON monitor or a phase flag', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'begin_minimal');
    if (method?.kind !== 'lro' || !method.polling) {
      throw new Error('expected LRO metadata');
    }
    const previous = method.polling;
    try {
      method.polling = { link: previous.link, termination: { kind: 'status-code' } };
      const content = new CodeGenerator(crate).emitContent().find(file => file.name.endsWith('clients/lro_status_test_snapshots_client.rs'))!.content;
      const body = content.slice(content.indexOf('pub fn begin_minimal('), content.indexOf('pub fn begin_mixed('));
      expect(body).not.toContain('body.json()');
      expect(body).not.toContain('matches!(&poller_state');
      expect(body).toContain('StatusCode::Accepted');
      expect(body.indexOf('let poller_status =')).toBeLessThan(body.indexOf('Url::parse(&operation_location)'));
      expect(body).toContain('.filter(|_| !matches!(&poller_status, PollerStatus::Succeeded | PollerStatus::Failed | PollerStatus::Canceled))');
    } finally {
      method.polling = previous;
    }
  });

  it('initializes a body polling link only when another poll is needed', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'begin_minimal');
    if (method?.kind !== 'lro' || !method.polling) {
      throw new Error('expected LRO metadata');
    }
    const previous = method.polling;
    const previousFinal = method.finalResultStrategy;
    try {
      method.polling = {
        ...previous,
        link: { kind: 'body', field: new rust.ModelField('polling_url', 'location', 'pubCrate', new rust.Option(new rust.StringType()), true) },
      };
      method.finalResultStrategy = { kind: 'header', headerName: 'location', propertyName: 'result' };
      const content = new CodeGenerator(crate).emitContent().find(file => file.name.endsWith('clients/lro_status_test_snapshots_client.rs'))!.content;
      const body = content.slice(content.indexOf('pub fn begin_minimal('), content.indexOf('pub fn begin_mixed('));
      expect(body).toContain('let is_initial = matches!(&poller_state, PollerState::Initial)');
      expect(body).toContain('let continuation = if is_initial');
      expect(body).toContain('if is_initial && !matches!(&poller_status, PollerStatus::Succeeded | PollerStatus::Failed | PollerStatus::Canceled)');
      expect(body.indexOf('let poller_status =')).toBeLessThan(body.indexOf('let continuation = if is_initial'));
      expect(body).toContain('#[serde(rename = "location")]');
      expect(body).not.toContain('if false');
      expect(body.match(/if is_initial/g)).toHaveLength(1);
      expect(body).toContain('body.json::<azure_core::Value>()?["result"]');
      expect(body).not.toContain('serde_json');
      expect(body).not.toContain('HeaderName::from_static("location")');
      expect(body).toContain('Ok(final_rsp.ok_or_else');
    } finally {
      method.polling = previous;
      method.finalResultStrategy = previousFinal;
    }
  });

  it('adapts an optional body polling link from the declared monitor', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'begin_body_monitor');
    if (method?.kind !== 'lro') {
      throw new Error('expected LRO metadata');
    }
    expect(method.polling?.link?.kind).toBe('body');
    expect(method.polling?.initial).toBeUndefined();
    expect(method.polling?.termination.kind).toBe('model-property');
  });

  it('selects only the modeled initial monitor and avoids shadowing operation inputs', () => {
    const method = crate.clients.flatMap(client => client.methods).find(method => method.name === 'begin_mixed');
    if (method?.kind !== 'lro') {
      throw new Error('expected LRO');
    }
    expect(method.polling?.initial?.kind).toBe('mixed');
    const content = new CodeGenerator(crate).emitContent().find(file => file.name.endsWith('clients/lro_status_test_snapshots_client.rs'))!.content;
    expect(content).toContain('let is_initial_response = matches!');
    expect(content).toContain('if is_initial_response {');
    expect(content).toContain('202 => {');
  });

  it('preserves TCGC status ranges and rejects overlapping incompatible response roles', async () => {
    const adapter = await createAdapter();
    const clients = [...adapter['ctx'].sdkPackage.clients];
    for (const client of clients) {
      clients.push(...client.children ?? []);
    }
    const methods = clients.flatMap(client => client.methods);
    const monitor = methods.find(method => method.name === 'monitor');
    const resource = methods.find(method => method.name === 'statusFlow');
    if (monitor?.kind !== 'lro' || resource?.kind !== 'lro') {
      throw new Error('expected LRO metadata');
    }
    const ranged = {
      ...monitor,
      operation: { ...monitor.operation, responses: [{ ...monitor.operation.responses[0], statusCodes: { start: 202, end: 203 } }] },
    };
    const adapted = crate.clients.flatMap(client => client.methods).find(method => method.name === 'begin_monitor');
    if (adapted?.kind !== 'lro' || adapted.polling?.termination.kind !== 'model-property') {
      throw new Error('expected monitor source');
    }
    const model = adapted.polling.termination.source.model;
    expect(adapter['adaptLroPollingStrategy'](ranged, model).initial).toBeUndefined();
    ranged.operation.responses.push({ ...resource.operation.responses[0], statusCodes: { start: 201, end: 202 } });
    expect(() => adapter['adaptLroPollingStrategy'](ranged, model)).toThrow('ambiguous initial response roles for HTTP 202');
    ranged.operation.responses[1].statusCodes = { start: 200, end: 201 };
    const strategy = adapter['adaptLroPollingStrategy'](ranged, model);
    expect(strategy.initial?.kind).toBe('mixed');
    if (strategy.initial?.kind === 'mixed') {
      expect(strategy.initial.responses.map(response => response.status)).toEqual([{ start: 200, end: 201 }, { start: 202, end: 203 }]);
    }
  });
});

describe('fixed non-body inputs', () => {
  let crate: rust.Crate;
  let files: Array<{ name: string; content: string }>;
  const emitterOptions: RustEmitterOptions = {
    'crate-name': 'misc_tests',
    'omit-constructors': false,
    'overwrite-cargo-toml': false,
    'overwrite-lib-rs': false,
    'emit-error-traits': false,
  };
  beforeAll(async () => {
    const program = await compile(NodeHost, resolve('test/tsp/MiscTests/main.tsp'), { noEmit: true });
    expect(program.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const adapter = await Adapter.create({ program, options: emitterOptions, emitterOutputDir: '', perf: createPerfReporter() });
    crate = adapter.tcgcToCrate();
    files = new CodeGenerator(crate).emitContent();
  }, 30000);

  function content(suffix: string): string {
    const file = files.find(file => file.name.endsWith(suffix));
    expect(file).toBeDefined();
    return file!.content;
  }

  it('links generated type and method references in documentation', () => {
    const client = content('clients/misc_tests_client.rs');
    expect(client).toContain('Creates a new [`MiscTestsClient`] requiring no authentication.');
    expect(client).toContain('Options used when creating a [`MiscTestsClient`]');
    expect(client).toContain('Returns the [`Url`] associated with this client.');
    expect(content('models/method_options.rs')).toContain(
      '[`MiscTestsClient::avoid_dupe_headers_one()`](crate::generated::clients::MiscTestsClient::avoid_dupe_headers_one())',
    );
    expect(content('models/models.rs')).toContain(
      'Contains results for [`MiscTestsClient::avoid_dupe_headers_one()`](crate::generated::clients::MiscTestsClient::avoid_dupe_headers_one())',
    );
    expect(content('models/header_traits.rs')).toContain(
      'for [`MiscTestsClient::avoid_dupe_headers_one()`](crate::generated::clients::MiscTestsClient::avoid_dupe_headers_one())',
    );
    expect(content('models/enums.rs')).toContain('Any other value not defined in [`Colors`].');
    expect(client).toContain('[`location`()](crate::generated::models::MiscTestsClientAvoidDupeHeadersOneResultHeaders::location)');
  });

  it.each([true, false, undefined])('ignores temp-omit-doc-links=%s and warns only when configured', async value => {
    const program = await compile(NodeHost, resolve('test/tsp/MiscTests/main.tsp'), { noEmit: true });
    expect(program.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const adapter = await Adapter.create({
      program,
      options: value === undefined ? emitterOptions : { ...emitterOptions, 'temp-omit-doc-links': value },
      emitterOutputDir: '',
      perf: createPerfReporter(),
    });
    expect(new CodeGenerator(adapter.tcgcToCrate()).emitContent()).toEqual(files);
    expect(program.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const warnings = program.diagnostics.filter(d => d.code === '@azure-tools/typespec-rust/DeprecatedOption');
    if (value === undefined) {
      expect(warnings).toEqual([]);
    } else {
      expect(warnings).toHaveLength(1);
      expect(warnings[0].severity).toBe('warning');
      expect(warnings[0].message).toContain('"temp-omit-doc-links" emitter option is deprecated and has no effect');
    }
  }, 30000);

  it('links imported subclients in nested namespaces without private module paths', async () => {
    const program = await compile(NodeHost, resolve('node_modules/@typespec/http-specs/specs/encode/numeric/main.tsp'), { noEmit: true });
    expect(program.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const adapter = await Adapter.create({
      program,
      options: { ...emitterOptions, 'crate-name': 'spector_numeric' },
      emitterOutputDir: '',
      perf: createPerfReporter(),
    });
    const nestedFiles = new CodeGenerator(adapter.tcgcToCrate()).emitContent();
    const client = nestedFiles.find(file => file.name.endsWith('clients/numeric_client.rs'))!.content;
    expect(client).toContain('use crate::property::clients::NumericPropertyClient;');
    expect(client).toContain('Returns a new instance of [`NumericPropertyClient`].');
  }, 30000);

  it('links methods and response headers in nested namespaces', async () => {
    const program = await compile(NodeHost, resolve('node_modules/@typespec/http-specs/specs/encode/datetime/main.tsp'), { noEmit: true });
    expect(program.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const adapter = await Adapter.create({
      program,
      options: { ...emitterOptions, 'crate-name': 'spector_datetime' },
      emitterOutputDir: '',
      perf: createPerfReporter(),
    });
    const nestedFiles = new CodeGenerator(adapter.tcgcToCrate()).emitContent();
    const client = nestedFiles.find(file => file.name.endsWith('clients/datetime_response_header_client.rs'))!.content;
    const modulePath = 'crate::response_header::generated';
    const traitName = 'DatetimeResponseHeaderClientDefaultResultHeaders';
    expect(client).toContain(`[\`value\`()](${modulePath}::models::${traitName}::value)`);
    expect(client).toContain(`[\`${traitName}\`]: ${modulePath}::models::${traitName}`);
    const models = nestedFiles.filter(file => file.name.startsWith('response_header/generated/models/')).map(file => file.content).join('\n');
    expect(models).toContain(
      `[\`DatetimeResponseHeaderClient::default()\`](${modulePath}::clients::DatetimeResponseHeaderClient::default())`,
    );
    expect(models).not.toContain('](crate::generated::clients::');
  }, 30000);

  it('omits fixed group fields while retaining dynamic fields and wire constants', () => {
    const options = content('models/method_options.rs');
    const group = options.match(/pub struct FixedInputs<'a> \{([^}]+)\}/)![1];
    expect(group.match(/pub \w+:/g)).toEqual(['pub name:', 'pub color:']);
    expect(group).toContain("name: &'a str");
    expect(group).toContain('color: Colors');
    const method = crate.clients.flatMap(c => c.methods).find(m => m.name === 'fixed_inputs')!;
    const fixed = method.params.filter(p => ['fixed', 'fixed_header', 'segment'].includes(p.name));
    expect(fixed).toHaveLength(3);
    expect(fixed.every(p => !('group' in p) || !p.group)).toBe(true);
    const client = content('clients/misc_tests_client.rs');
    expect(client).toContain("inputs: FixedInputs<'_>");
    expect(client).toContain('query_builder.set_pair("fixed", "fixed")');
    expect(client).toContain('request.insert_header("x-fixed", Colors::Blue.to_string())');
    expect(client).toContain('path.replace("{segment}", "constant")');
  });

  it('eliminates fixed-only groups and does not expose ungrouped or client constants', () => {
    expect(files.some(f => f.content.includes('struct OnlyFixedInputs'))).toBe(false);
    const client = content('clients/misc_tests_client.rs');
    for (const name of ['only_fixed_inputs', 'ungrouped_fixed_inputs']) {
      const signature = client.match(new RegExp(`pub async fn ${name}\\(([^]*?)\\) ->`))![1];
      expect(signature.replace(/\s+/g, ' ')).toMatch(/^&self, options: Option<\w+<'_>>$/);
    }
    expect(client).not.toContain('client_fixed:');
    expect(client).not.toContain('self.client_fixed');
    expect(client).toContain('query_builder.set_pair("clientFixed", "client")');
  });

  it('preserves optional fixed enum presence checks and literal serialization', () => {
    const options = content('models/method_options.rs');
    expect(options).toContain('pub optional_fixed: Option<String>');
    expect(options).toContain('pub optional_color: Option<Colors>');
    expect(options).toContain('pub optional_header: Option<Colors>');
    const client = content('clients/misc_tests_client.rs');
    expect(client).not.toContain('options.optional_fixed.is_some()');
    expect(client).toMatch(/if options.optional_color.is_some\(\) \{\s*query_builder.set_pair\("optionalColor", Colors::Blue.to_string\(\)\);/);
    expect(client).toMatch(/if options.optional_header.is_some\(\) \{\s*request.insert_header\("x-optional-fixed", Colors::Green.to_string\(\)\);/);
    expect(client).not.toContain('let Some(optional_fixed)');
    expect(client).not.toContain('let Some(optional_header)');
    expect(client).toContain('query_builder.set_pair("optionalFixed", "optional")');
    expect(client).toContain('request.insert_header("x-optional-fixed", Colors::Green.to_string())');
  });

  it('preserves optional-only group models referenced by body and response models', () => {
    const models = content('models/models.rs');
    const options = content('models/method_options.rs');
    const client = content('clients/misc_tests_client.rs');
    for (const name of ['OptionalBodyInputs', 'OptionalResponseInputs']) {
      expect(models).toContain(`pub struct ${name} {`);
      expect(models).toContain(`pub inputs: Option<${name}>`);
      expect(options).not.toContain(`pub struct ${name}`);
    }
    for (const name of ['optional_body_inputs', 'optional_response_inputs']) {
      const signature = client.match(new RegExp(`pub async fn ${name}\\(([^]*?)\\) ->`))![1];
      expect(signature.replace(/\s+/g, ' ')).toMatch(/^&self, options: Option<\w+<'_>>$/);
    }
    expect(client).toContain('body: RequestContent<SharedOptionalBody>');
    expect(client).toContain('Response<SharedOptionalResponse>');
  });

  it('preserves body-model and spread-body literal fields', () => {
    const model = content('models/models.rs').match(/pub struct FixedBody \{([^]*?)\n\}/)![1];
    expect(model).toContain('pub fixed: Option<String>');
    expect(model).toContain('pub fixed_enum: Option<Colors>');
    expect(model).toContain('pub optional_fixed: Option<String>');
    expect(model).toContain('serialize_with');
    const client = content('clients/misc_tests_client.rs');
    expect(client).toContain('body: RequestContent<FixedBody>');
    expect(client).toMatch(/pub async fn fixed_spread_body\([^]*?fixed: String,[^]*?fixed_enum: Colors,/);
  });
});

describe('typespec-rust: tcgcadapter', () => {
  describe('helpers', () => {
    it('fixUpEnumValueName', () => {
      strictEqual(naming.fixUpEnumValueNameWorker('fooBar'), 'FooBar');
      strictEqual(naming.fixUpEnumValueNameWorker('foo_bar'), 'FooBar');
      strictEqual(naming.fixUpEnumValueNameWorker('V2022_12_01_preview'), 'V2022_12_01Preview');
      strictEqual(naming.fixUpEnumValueNameWorker('V7.6_preview.1'), 'V7_6Preview1');
      strictEqual(naming.fixUpEnumValueNameWorker('RSA_AES_KEY_WRAP_256'), 'RsaAesKeyWrap256');
      strictEqual(naming.fixUpEnumValueNameWorker('CKM_AES_KEY_WRAP'), 'CkmAesKeyWrap');
      strictEqual(naming.fixUpEnumValueNameWorker('RSA1_5'), 'Rsa1_5');
      strictEqual(naming.fixUpEnumValueNameWorker('RSA'), 'Rsa');
      strictEqual(naming.fixUpEnumValueNameWorker('RSA-OAEP'), 'RsaOaep');
      strictEqual(naming.fixUpEnumValueNameWorker('RSA-OAEP-256'), 'RsaOaep256');
      strictEqual(naming.fixUpEnumValueNameWorker('P-256K'), 'P256K');
      strictEqual(naming.fixUpEnumValueNameWorker('42'), 'INVLD_IDENTIFIER_42');
      strictEqual(naming.fixUpEnumValueNameWorker('3.14'), 'INVLD_IDENTIFIER_3_14');
      strictEqual(naming.fixUpEnumValueNameWorker('42'), 'INVLD_IDENTIFIER_42');
      strictEqual(naming.fixUpEnumValueNameWorker('3.14'), 'INVLD_IDENTIFIER_3_14');
      strictEqual(naming.fixUpEnumValueNameWorker('A128CBC'), 'A128Cbc');
      strictEqual(naming.fixUpEnumValueNameWorker('A128CBCPAD'), 'A128Cbcpad');
      strictEqual(naming.fixUpEnumValueNameWorker('aaBBcc'), 'AaBBcc');
      strictEqual(naming.fixUpEnumValueNameWorker('aa12BBB'), 'Aa12Bbb');
      strictEqual(naming.fixUpEnumValueNameWorker('XMLHttpRequest'), 'XmlHttpRequest');
      strictEqual(naming.fixUpEnumValueNameWorker('HTTPSConnection'), 'HttpsConnection');
      strictEqual(naming.fixUpEnumValueNameWorker('IOError'), 'IoError');
      strictEqual(naming.fixUpEnumValueNameWorker('URLParser'), 'UrlParser');
      strictEqual(naming.fixUpEnumValueNameWorker('HTMLElement'), 'HtmlElement');
      strictEqual(naming.fixUpEnumValueNameWorker('myVarName'), 'MyVarName');
      strictEqual(naming.fixUpEnumValueNameWorker('someHTTPConnection'), 'SomeHttpConnection');
      strictEqual(naming.fixUpEnumValueNameWorker('value123ABC'), 'Value123Abc');
      strictEqual(naming.fixUpEnumValueNameWorker('ABC123DEF'), 'Abc123Def');
      strictEqual(naming.fixUpEnumValueNameWorker('testABC123DEF456'), 'TestAbc123Def456');
      strictEqual(naming.fixUpEnumValueNameWorker('a-1-bb-BB'), 'A1BbBb');
      strictEqual(naming.fixUpEnumValueNameWorker('test_123_ABC'), 'Test123Abc');
      strictEqual(naming.fixUpEnumValueNameWorker('my-var-NAME'), 'MyVarName');
      strictEqual(naming.fixUpEnumValueNameWorker('RSA_OAEP256'), 'RsaOaep256');
      strictEqual(naming.fixUpEnumValueNameWorker('A256_CBCPAD'), 'A256Cbcpad');
      strictEqual(naming.fixUpEnumValueNameWorker('CKM_AES256_WRAP'), 'CkmAes256Wrap');
      strictEqual(naming.fixUpEnumValueNameWorker('ABCD'), 'Abcd');
      strictEqual(naming.fixUpEnumValueNameWorker('abcd'), 'Abcd');
      strictEqual(naming.fixUpEnumValueNameWorker('A'), 'A');
      strictEqual(naming.fixUpEnumValueNameWorker('123ABC'), 'INVLD_IDENTIFIER_123Abc');
      strictEqual(naming.fixUpEnumValueNameWorker('a1b2c3'), 'A1B2C3');
    });

    it('sortClientParameters', () => {
      const endpointParam = new rust.ClientEndpointParameter('endpoint');
      const credentialParam = new rust.ClientCredentialParameter('credential', new rust.StringType());
      const someOtherParam = new rust.ClientSupplementalEndpointParameter('something', new rust.StringType(), true, 'segment');

      let params = new Array<rust.ClientParameter>(endpointParam, credentialParam, someOtherParam);
      helpers.sortClientParameters(params);
      deepEqual(params, [endpointParam, credentialParam, someOtherParam]);

      params = new Array<rust.ClientParameter>(credentialParam, endpointParam, someOtherParam);
      helpers.sortClientParameters(params);
      deepEqual(params, [endpointParam, credentialParam, someOtherParam]);

      params = new Array<rust.ClientParameter>(someOtherParam, credentialParam, endpointParam);
      helpers.sortClientParameters(params);
      deepEqual(params, [endpointParam, credentialParam, someOtherParam]);

      params = new Array<rust.ClientParameter>(endpointParam, credentialParam);
      helpers.sortClientParameters(params);
      deepEqual(params, [endpointParam, credentialParam]);

      params = new Array<rust.ClientParameter>(credentialParam, endpointParam);
      helpers.sortClientParameters(params);
      deepEqual(params, [endpointParam, credentialParam]);

      params = new Array<rust.ClientParameter>(endpointParam, someOtherParam);
      helpers.sortClientParameters(params);
      deepEqual(params, [endpointParam, someOtherParam]);

      params = new Array<rust.ClientParameter>(someOtherParam, endpointParam);
      helpers.sortClientParameters(params);
      deepEqual(params, [endpointParam, someOtherParam]);
    });

    it('formatDocs', () => {
      strictEqual(helpers.formatDocs('does not change'), 'does not change');
      strictEqual(helpers.formatDocs('https://contoso.com/some-link becomes a hyperlink'), '<https://contoso.com/some-link> becomes a hyperlink');
      strictEqual(helpers.formatDocs('hyperlink https://contoso.com/some-link'), 'hyperlink <https://contoso.com/some-link>');
      strictEqual(helpers.formatDocs('make https://contoso.com/some-link a hyperlink'), 'make <https://contoso.com/some-link> a hyperlink');
      strictEqual(helpers.formatDocs('skip the period https://contoso.com/some-link.'), 'skip the period <https://contoso.com/some-link>.');
      strictEqual(helpers.formatDocs('already angled <https://contoso.com/some-link>'), 'already angled <https://contoso.com/some-link>');
      strictEqual(helpers.formatDocs('anchor <a href="https://contoso.com/fake/link">to markdown.</a> inline'), 'anchor [to markdown.](https://contoso.com/fake/link) inline');
      strictEqual(helpers.formatDocs('anchor <a href="https://contoso.com/fake/link">to markdown.</a> and https://contoso.com/some-link'), 'anchor [to markdown.](https://contoso.com/fake/link) and <https://contoso.com/some-link>');
      strictEqual(helpers.formatDocs('https://contoso.com/some-link anchor <a href="https://contoso.com/fake/link">to markdown.</a>'), '<https://contoso.com/some-link> anchor [to markdown.](https://contoso.com/fake/link)');
      strictEqual(helpers.formatDocs('https://contoso.com/some-link-one https://contoso.com/some-link-two https://contoso.com/some-link-three'), '<https://contoso.com/some-link-one> <https://contoso.com/some-link-two> <https://contoso.com/some-link-three>');
    });

    it('formatVisibility', () => {
      // undefined or empty visibility means unrestricted
      strictEqual(formatVisibility(undefined), undefined);
      strictEqual(formatVisibility([]), undefined);

      // all lifecycle flags means unrestricted
      strictEqual(formatVisibility([Visibility.All]), undefined);
      strictEqual(formatVisibility([Visibility.Read, Visibility.Create, Visibility.Update, Visibility.Delete, Visibility.Query]), undefined);

      // single visibility
      strictEqual(formatVisibility([Visibility.Read]), 'Read');
      strictEqual(formatVisibility([Visibility.Create]), 'Create');
      strictEqual(formatVisibility([Visibility.Update]), 'Update');
      strictEqual(formatVisibility([Visibility.Delete]), 'Delete');
      strictEqual(formatVisibility([Visibility.Query]), 'Query');

      // multiple visibilities are sorted alphabetically
      strictEqual(formatVisibility([Visibility.Create, Visibility.Update]), 'Create, Update');
      strictEqual(formatVisibility([Visibility.Read, Visibility.Create]), 'Create, Read');
      strictEqual(formatVisibility([Visibility.Create, Visibility.Update, Visibility.Delete]), 'Create, Delete, Update');
    });
  });
});
