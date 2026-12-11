/*---------------------------------------------------------------------------------------------
*  Copyright (c) Microsoft Corporation. All rights reserved.
*  Licensed under the MIT License. See License.txt in the project root for license information.
*--------------------------------------------------------------------------------------------*/

// cspell: ignore ifblock

import * as rust from '../src/codemodel/index.js';
import { CodeGenerator } from '../src/codegen/codeGenerator.js';
import * as helpers from '../src/codegen/helpers.js';
import { strictEqual } from 'assert';
import { describe, it } from 'vitest';

function createClient(crate: rust.Crate, name: string): rust.Client {
  const client = new rust.Client(name, crate);
  client.languageIndependentName = name;
  client.endpoint = new rust.StructField('endpoint', 'pubCrate', new rust.Url(crate));
  client.fields.push(client.endpoint);
  client.fields.push(new rust.StructField('pipeline', 'pubCrate', new rust.ExternalType(crate, 'Pipeline', 'azure_core::http')));
  crate.clients.push(client);
  return client;
}

// Kept generic instead of enumerating a poller-specific union member. Add that
// explicit branch here if poller helper generation needs it.
function createMethodOptionsStruct<T extends rust.Type & { lifetime: rust.Lifetime }>(
  crate: rust.Crate,
  name: string,
  methodOptionsType: T
): rust.ParameterGroup<rust.Option<rust.Struct>> {
  const optionsStruct = new rust.Struct(name, 'pub');
  optionsStruct.lifetime = methodOptionsType.lifetime;
  const methodOptionsField = new rust.StructField('method_options', 'pub', methodOptionsType);
  optionsStruct.fields.push(methodOptionsField);
  return new rust.ParameterGroup('options', new rust.Option(optionsStruct));
}

function getClientContent(crate: rust.Crate, fileName: string): string {
  const codegen = new CodeGenerator(crate);
  const clientFile = codegen.emitContent().find((file) => file.name.endsWith(fileName));
  if (!clientFile) {
    throw new Error(`missing generated client file ${fileName}`);
  }
  return clientFile.content;
}

describe('typespec-rust: codegen', () => {
  describe('generateCargoTomlFile', () => {
    it('default Cargo.toml file', () => {
      const expected = '[package]\n' +
        'name = "test_crate"\n' +
        'version = "1.2.3"\n' +
        'authors.workspace = true\n' +
        'edition.workspace = true\n' +
        'license.workspace = true\n' +
        'repository.workspace = true\n' +
        'rust-version.workspace = true\n' +
        'exclude.workspace = true\n' +
        '\n' +
        '[features]\n' +
        'default = ["azure_core/default"]\n';

      const codegen = new CodeGenerator(new rust.Crate('test_crate', '1.2.3', 'azure-arm'));
      const cargoToml = codegen.emitCargoToml();
      strictEqual(cargoToml, expected);
    });

    it('default Cargo.toml file with dependencies', () => {
      const expected = '[package]\n' +
        'name = "test_crate"\n' +
        'version = "1.2.3"\n' +
        'authors.workspace = true\n' +
        'edition.workspace = true\n' +
        'license.workspace = true\n' +
        'repository.workspace = true\n' +
        'rust-version.workspace = true\n' +
        'exclude.workspace = true\n' +
        '\n' +
        '[features]\n' +
        'default = ["azure_core/default"]\n' +
        '\n' +
        '[dependencies]\n' +
        'azure_core = { workspace = true, default-features = false }\n';

      const crate = new rust.Crate('test_crate', '1.2.3', 'data-plane');
      crate.dependencies.push(new rust.CrateDependency('azure_core'));
      const codegen = new CodeGenerator(crate);
      const cargoToml = codegen.emitCargoToml();
      strictEqual(cargoToml, expected);
    });
  });

  describe('helpers', () => {
    it('annotationDerive', () => {
      strictEqual(helpers.annotationDerive(true), '#[derive(Clone, Deserialize, SafeDebug, Serialize)]\n');
      strictEqual(helpers.annotationDerive(true, 'Copy'), '#[derive(Clone, Copy, Deserialize, SafeDebug, Serialize)]\n');
      strictEqual(helpers.annotationDerive(true, '', 'Copy'), '#[derive(Clone, Copy, Deserialize, SafeDebug, Serialize)]\n');
      strictEqual(helpers.annotationDerive(false), '#[derive(Clone, SafeDebug)]\n');
      strictEqual(helpers.annotationDerive(false, 'Copy'), '#[derive(Clone, Copy, SafeDebug)]\n');
      strictEqual(helpers.annotationDerive(false, '', 'Copy'), '#[derive(Clone, Copy, SafeDebug)]\n');
    });

    it('emitVisibility', () => {
      strictEqual(helpers.emitVisibility('pub'), 'pub ');
      strictEqual(helpers.emitVisibility('pubCrate'), 'pub(crate) ');
    });

    it('indent', () => {
      const indent = new helpers.indentation();
      strictEqual(indent.get(), '    ');
      strictEqual(indent.push().get(), '        ');
      strictEqual(indent.push().get(), '            ');
      strictEqual(indent.pop().get(), '        ');
      strictEqual(indent.pop().get(), '    ');
      strictEqual(indent.get(), '    ');
    });

    it('buildIfBlock', () => {
      const indent = new helpers.indentation(0);
      const ifblock = helpers.buildIfBlock(indent, {
        condition: 'foo == bar',
        body: (indent) => { return `${indent.get()}bing = bong;\n`; }
      });
      const expected =
        'if foo == bar {\n' +
        '    bing = bong;\n' +
        '}';
      strictEqual(ifblock, expected);
    });

    it('buildMatch', () => {
      const indent = new helpers.indentation(0);
      const match = helpers.buildMatch(indent, 'cond', [
        {
          pattern: 'Some(foo)',
          body: (ind) => {
            return `${ind.get()}${helpers.buildIfBlock(ind, {
              condition: 'foo == bar',
              body: (ind) => `${ind.get()}bing = bong;\n`
            })}\n`;
          }
        },
        {
          pattern: 'None',
          body: (ind) => { return `${ind.get()}the none branch;\n`; }
        }
      ]);
      const expected =
        'match cond {\n' +
        '    Some(foo) => {\n' +
        '        if foo == bar {\n' +
        '            bing = bong;\n' +
        '        }\n' +
        '    },\n' +
        '    None => {\n' +
        '        the none branch;\n' +
        '    },\n' +
        '}';
      strictEqual(match, expected);
    });

    it('buildMatch with return types', () => {
      const indent = new helpers.indentation(0);
      const match = helpers.buildMatch(indent, 'cond', [
        {
          pattern: 'Some(foo)',
          returns: 'Returns1',
          body: (ind) => {
            return `${ind.get()}${helpers.buildIfBlock(ind, {
              condition: 'foo == bar',
              body: (ind) => `${ind.get()}bing = bong;\n`
            })}\n`;
          }
        },
        {
          pattern: 'None',
          returns: 'Returns2',
          body: (ind) => { return `${ind.get()}the none branch;\n`; }
        }
      ]);
      const expected =
        'match cond {\n' +
        '    Some(foo) => Returns1 {\n' +
        '        if foo == bar {\n' +
        '            bing = bong;\n' +
        '        }\n' +
        '    },\n' +
        '    None => Returns2 {\n' +
        '        the none branch;\n' +
        '    },\n' +
        '}';
      strictEqual(match, expected);
    });
  });

  describe('serde defaults', () => {
    for (const visibility of ['pub', 'pubCrate'] as const) {
      for (const flags of [rust.ModelFlags.Input, rust.ModelFlags.Output, rust.ModelFlags.Input | rust.ModelFlags.Output]) {
        it(`defaults non-optional fields for ${visibility} models with usage ${flags}`, () => {
          const crate = new rust.Crate('test_crate', '1.2.3', 'data-plane');
          const ranges = new rust.Model('Ranges', visibility, flags, crate);
          ranges.fields.push(new rust.ModelField('range', 'Range', visibility, new rust.Vector(new rust.StringType()), false));
          const layout = new rust.Model('Layout', visibility, flags, crate);
          layout.fields.push(new rust.ModelField('ranges', 'Ranges', visibility, ranges, false));
          layout.fields.push(new rust.ModelField('name', 'Name', visibility, new rust.Option(new rust.StringType()), true));
          crate.models.push(layout, ranges);

          const models = new CodeGenerator(crate).emitContent().find((file) => file.name === 'generated/models/models.rs');
          strictEqual(models?.content.includes('#[serde(default, rename = "Ranges")]'), true);
          strictEqual(models?.content.includes('#[serde(default, rename = "Range")]'), true);
          strictEqual(models?.content.includes('#[serde(rename = "Name", skip_serializing_if = "Option::is_none")]'), true);
        });
      }
    }

    it('does not default required fields in spread parameter helpers', () => {
      const crate = new rust.Crate('test_crate', '1.2.3', 'data-plane');
      const model = new rust.Model('SpreadParams', 'pubCrate', rust.ModelFlags.Unspecified, crate);
      model.fields.push(new rust.ModelField('name', 'name', 'pubCrate', new rust.StringType(), false));
      crate.models.push(model);

      const models = new CodeGenerator(crate).emitContent().find((file) => file.name === 'generated/models/models.rs');
      strictEqual(models?.content.includes('pub(crate) name: String,'), true);
      strictEqual(models?.content.includes('#[serde(default'), false);
    });
  });

  it('emits custom serialize_with for offsetDateTime fields', () => {
    const crate = new rust.Crate('test_crate', '1.2.3', 'data-plane');
    const model = new rust.Model('Sample', 'pub', rust.ModelFlags.Output, crate);
    const field = new rust.ModelField(
      'time',
      'time',
      'pub',
      new rust.Option(new rust.OffsetDateTime(crate, 'rfc3339', false)),
      true
    );
    field.customizations.push(new rust.SerializeWith('crate::models::serialize_time'));
    model.fields.push(field);
    crate.models.push(model);

    const codegen = new CodeGenerator(crate);
    const models = codegen.emitContent().find((file) => file.name === 'generated/models/models.rs');

    strictEqual(models?.content.includes('deserialize_with = "azure_core::time::rfc3339::option::deserialize"'), true);
    strictEqual(models?.content.includes('serialize_with = "crate::models::serialize_time"'), true);
    strictEqual(models?.content.includes('with = "azure_core::time::rfc3339::option"'), false);
  });

  it('emits a Page helper struct for nextLink pagers', () => {
    const crate = new rust.Crate('test_crate', '1.2.3', 'data-plane');
    const client = createClient(crate, 'WidgetClient');
    const lifetime = new rust.Lifetime('a');
    const options = createMethodOptionsStruct(
      crate,
      'WidgetClientListWidgetsOptions',
      new rust.PagerOptions(crate, lifetime, 'nextLink')
    );
    const responseModel = new rust.Model('WidgetPage', 'pub', rust.ModelFlags.Output, crate);
    const itemsField = new rust.ModelField('items', 'items', 'pub', new rust.Vector(new rust.StringType()), false);
    itemsField.flags = rust.ModelFieldFlags.PageItems;
    const nextLinkField = new rust.ModelField('next_link', '@nextLink', 'pub', new rust.Option(new rust.StringType()), true);
    responseModel.fields.push(itemsField, nextLinkField);
    crate.models.push(responseModel);

    const method = new rust.PageableMethod('list_widgets', 'WidgetClient.listWidgets', client, 'pub', options, 'get', '/widgets');
    method.returns = new rust.Result(
      crate,
      new rust.Pager(crate, new rust.Response(crate, responseModel, 'JsonFormat'), 'nextLink')
    );
    method.strategy = new rust.PageableStrategyNextLink([nextLinkField]);
    strictEqual(method.strategy.httpMethod, 'get');
    method.statusCodes = [];
    client.methods.push(method);

    const clientContent = getClientContent(crate, 'generated/clients/widget_client.rs');

    strictEqual(clientContent.includes('struct WidgetClientListWidgetsPage {'), true);
    strictEqual(clientContent.includes('#[serde(rename = "@nextLink")]'), true);
    strictEqual(clientContent.includes('let res: WidgetClientListWidgetsPage = json::from_json(&body)?;'), true);
  });

  describe('next-link request verbs', () => {
    for (const [initialVerb, nextVerb, nextLinkName] of [
      ['post', 'get', 'next_link'],
      ['post', 'post', 'next_link'],
      ['get', 'post', 'next_link'],
      ['get', 'get', 'next_link'],
      ['post', 'get', 'is_initial'],
    ] as const) {
      it(`uses ${initialVerb} initially and ${nextVerb} for ${nextLinkName} links`, () => {
        const crate = new rust.Crate('test_crate', '1.2.3', 'data-plane');
        const client = createClient(crate, 'WidgetClient');
        const options = createMethodOptionsStruct(
          crate, 'WidgetClientListOptions', new rust.PagerOptions(crate, new rust.Lifetime('a'), 'nextLink')
        );
        const page = new rust.Model('WidgetPage', 'pub', rust.ModelFlags.Output, crate);
        const items = new rust.ModelField('items', 'items', 'pub', new rust.Vector(new rust.StringType()), false);
        items.flags = rust.ModelFieldFlags.PageItems;
        const nextLink = new rust.ModelField(nextLinkName, 'nextLink', 'pub', new rust.Option(new rust.StringType()), true);
        page.fields.push(items, nextLink);
        crate.models.push(page);
        const method = new rust.PageableMethod('list', 'WidgetClient.list', client, 'pub', options, initialVerb, '/widgets');
        method.returns = new rust.Result(crate, new rust.Pager(crate, new rust.Response(crate, page, 'JsonFormat'), 'nextLink'));
        method.strategy = new rust.PageableStrategyNextLink([nextLink], nextVerb);
        method.statusCodes = [200];
        if (initialVerb === 'post') {
          method.params.push(new rust.BodyParameter('body', 'method', false, new rust.RequestContent(crate, new rust.StringType(), 'JsonFormat')));
          method.params.push(new rust.HeaderScalarParameter('content_type', 'content-type', 'method', false, new rust.StringType()));
        }
        client.methods.push(method);

        const content = getClientContent(crate, 'generated/clients/widget_client.rs');
        strictEqual(content.includes(`Request::new(url, Method::${initialVerb === 'post' ? 'Post' : 'Get'})`), true);
        if (initialVerb !== nextVerb) {
          const initialPageVar = nextLinkName === 'is_initial' ? 'is_initial_0' : 'is_initial';
          strictEqual(content.includes(`let ${initialPageVar} = matches!(&${nextLinkName}, PagerState::Initial);`), true);
          strictEqual(content.includes(`if ${initialPageVar} {`), true);
          const continuation = content.slice(content.indexOf('} else {'), content.indexOf('let pipeline = pipeline.clone();'));
          strictEqual(continuation.includes(`Request::new(url, Method::${nextVerb === 'post' ? 'Post' : 'Get'})`), true);
          strictEqual(continuation.includes('set_body'), false);
          strictEqual(continuation.includes('content-type'), false);
        } else {
          strictEqual(content.includes('let is_initial'), false);
        }
        strictEqual(content.includes('request.set_body(body.clone());'), initialVerb === 'post');
      });
    }
  });

  describe('LRO output formats', () => {
    for (const [crateType, hasResult, format] of [
      ['azure-arm', false, 'NoFormat'],
      ['data-plane', false, 'JsonFormat'],
      ['azure-arm', true, 'JsonFormat'],
    ] as const) {
      it(`uses ${format} for ${crateType} ${hasResult ? 'resource' : 'empty'} results`, () => {
        const crate = new rust.Crate('test_crate', '1.2.3', crateType);
        const client = createClient(crate, 'WidgetClient');
        const options = createMethodOptionsStruct(
          crate,
          'WidgetClientBeginCreateOptions',
          new rust.PollerOptions(crate, new rust.Lifetime('a'))
        );
        const status = new rust.Model('CreateStatus', 'pub', rust.ModelFlags.Output, crate);
        status.fields.push(new rust.ModelField('status', 'status', 'pub', new rust.Option(new rust.StringType()), true));
        crate.models.push(status);
        const poller = new rust.Poller(crate, new rust.Response(crate, status, 'JsonFormat'));
        if (hasResult) {
          const resource = new rust.Model('Widget', 'pub', rust.ModelFlags.Output, crate);
          crate.models.push(resource);
          poller.resultType = new rust.Response(crate, resource, 'JsonFormat');
        }
        const method = new rust.LroMethod(
          'begin_create', 'WidgetClient.beginCreate', client, 'pub', options, 'post', '/widgets',
          new rust.LroFinalResultStrategyOriginalUri()
        );
        method.returns = new rust.Result(crate, poller);
        method.statusCodes = [];
        client.methods.push(method);

        const implementations = new CodeGenerator(crate).emitContent().find(file => file.name.endsWith('models/models_impl.rs'))?.content;
        strictEqual(implementations?.includes(`type Format = ${format};`), true);
        strictEqual(implementations?.includes(`type Output = ${hasResult ? 'Widget' : '()'};`), true);
      });
    }
  });

  describe('selected operation monitors', () => {
    function selectedMonitor(nested: boolean, optional: boolean, customize: boolean, customizeParent = false, initialMonitor = false): string {
      const crate = new rust.Crate('test_crate', '1.2.3', 'data-plane');
      const client = createClient(crate, 'WidgetClient');
      const options = createMethodOptionsStruct(crate, 'WidgetClientBeginCreateOptions',
        new rust.PollerOptions(crate, new rust.Lifetime('a')));
      const model = new rust.Model('CreateStatus', 'pub', rust.ModelFlags.Output, crate);
      const status = new rust.ModelField('operation_status', 'operationStatus', 'pub',
        optional ? new rust.Option(new rust.StringType()) : new rust.StringType(), optional);
      if (customize) {
        status.flags |= rust.ModelFieldFlags.DeserializeEmptyStringAsNone;
        status.customizations.push(new rust.DeserializeWith('crate::models::deserialize_status'));
      }
      const inner = nested ? new rust.Model('Details', 'pub', rust.ModelFlags.Output, crate) : model;
      inner.fields.push(status, new rust.ModelField('unrelated', 'unrelated', 'pub', new rust.Option(new rust.StringType()), true));
      const parent = new rust.ModelField('properties', 'properties', 'pub', new rust.Option(inner), true);
      if (initialMonitor) {
        parent.name = parent.serde = 'initial';
      }
      if (customizeParent) {
        parent.customizations.push(new rust.DeserializeWith('crate::models::deserialize_details'));
        model.fields.push(new rust.ModelField('other', 'other', 'pub', new rust.Option(new rust.StringType()), true));
      }
      if (nested) {
        model.fields.push(parent);
        crate.models.push(inner);
      }
      crate.models.push(model);
      const method = new rust.LroMethod('begin_create', 'WidgetClient.beginCreate', client, 'pub', options, 'post', '/widgets',
        new rust.LroFinalResultStrategyOriginalUri());
      method.returns = new rust.Result(crate, new rust.Poller(crate, new rust.Response(crate, model, 'JsonFormat')));
      method.statusCodes = [200];
      method.polling = {
        link: { kind: 'header', name: 'operation-location' },
        termination: { kind: 'model-property', source: { model, path: nested ? [parent, status] : [status] } },
      };
      if (initialMonitor) {
        method.polling.initial = { kind: 'monitor', source: { model: inner, path: [status] } };
      }
      client.methods.push(method);
      return getClientContent(crate, 'generated/clients/widget_client.rs');
    }

    it('projects nested fields using adapted names and rejects missing optional parents or status', () => {
      const content = selectedMonitor(true, true, false);
      strictEqual(content.includes('struct WidgetClientBeginCreateMonitorProperties'), true);
      strictEqual(content.includes('properties: Option<WidgetClientBeginCreateMonitorProperties>'), true);
      strictEqual(content.includes('#[serde(rename = "operationStatus")]'), true);
      strictEqual(content.includes('operation_status: Option<String>'), true);
      strictEqual(content.includes('res.properties.as_ref().ok_or_else'), true);
      strictEqual(content.includes('match &res.operation_status'), true);
      strictEqual(content.includes('matches!(&poller_state'), false);
    });

    it('leaves required-field validation to the deserializer and wraps its errors', () => {
      const content = selectedMonitor(false, false, false);
      strictEqual(content.includes('operation_status: String'), true);
      strictEqual(content.includes('Error::with_error(ErrorKind::DataConversion, error, "invalid long-running operation status monitor")'), true);
      strictEqual(content.includes('missing an operation status'), false);
      strictEqual(content.includes('PollerStatus::from(res.operation_status.as_ref())'), true);
    });

    it('shares rename and deserializer selection with public fields without losing override precedence', () => {
      const content = selectedMonitor(false, true, true);
      strictEqual(content.includes('#[serde(rename = "operationStatus", deserialize_with = "crate::models::deserialize_status")]'), true);
      strictEqual(content.includes('empty_as_null'), false);
      strictEqual(content.includes('std::borrow::Cow'), false);
      strictEqual(content.includes('serde_json'), false);
    });

    it('preserves the original nested type expected by a custom parent deserializer', () => {
      const content = selectedMonitor(true, true, false, true);
      strictEqual(content.includes('#[serde(deserialize_with = "crate::models::deserialize_details")]'), true);
      strictEqual(content.includes('properties: Option<Details>'), true);
      strictEqual(content.includes('struct WidgetClientBeginCreateMonitorProperties'), false);
      strictEqual(content.includes('res.properties.as_ref().ok_or_else'), true);
    });

    it('allocates initial helper names without colliding with nested polling helpers', () => {
      const content = selectedMonitor(true, true, false, false, true);
      const names = [...content.matchAll(/struct (WidgetClientBeginCreateMonitor\w*)/g)].map(match => match[1]);
      strictEqual(names.length, 3);
      strictEqual(new Set(names).size, names.length);
      strictEqual(content.includes('let res: WidgetClientBeginCreateMonitorInitial_0 = body.json()'), true);
    });
  });

  it('pollers still deserialize the full status model when status is present', () => {
    const crate = new rust.Crate('test_crate', '1.2.3', 'data-plane');
    const client = createClient(crate, 'WidgetClient');
    const lifetime = new rust.Lifetime('a');
    const options = createMethodOptionsStruct(
      crate,
      'WidgetClientBeginCreateOptions',
      new rust.PollerOptions(crate, lifetime)
    );
    const statusModel = new rust.Model('CreateStatus', 'pub', rust.ModelFlags.Output, crate);
    statusModel.fields.push(new rust.ModelField('status', 'status', 'pub', new rust.Option(new rust.StringType()), true));
    crate.models.push(statusModel);

    const method = new rust.LroMethod(
      'begin_create',
      'WidgetClient.beginCreate',
      client,
      'pub',
      options,
      'post',
      '/widgets',
      new rust.LroFinalResultStrategyOriginalUri()
    );
    method.returns = new rust.Result(
      crate,
      new rust.Poller(crate, new rust.Response(crate, statusModel, 'JsonFormat'))
    );
    method.statusCodes = [];
    client.methods.push(method);

    const clientContent = getClientContent(crate, 'generated/clients/widget_client.rs');

    strictEqual(clientContent.includes('struct WidgetClientBeginCreateMonitor {'), false);
    strictEqual(clientContent.includes('let res: CreateStatus = json::from_json(&body)?;'), true);
    strictEqual(clientContent.includes('let poller_status:'), false);
    strictEqual(clientContent.includes('let poller_status = res.status();'), true);
    strictEqual(clientContent.includes('Ok(match poller_status {'), true);
  });

  it('pollers still deserialize the full status model when no status field is present', () => {
    const crate = new rust.Crate('test_crate', '1.2.3', 'data-plane');
    const client = createClient(crate, 'WidgetClient');
    const lifetime = new rust.Lifetime('a');
    const options = createMethodOptionsStruct(
      crate,
      'WidgetClientBeginDeleteOptions',
      new rust.PollerOptions(crate, lifetime)
    );
    const statusModel = new rust.Model('DeleteStatus', 'pub', rust.ModelFlags.Output, crate);
    statusModel.fields.push(new rust.ModelField('operation_id', 'operationId', 'pub', new rust.StringType(), false));
    crate.models.push(statusModel);

    const method = new rust.LroMethod(
      'begin_delete',
      'WidgetClient.beginDelete',
      client,
      'pub',
      options,
      'delete',
      '/widgets',
      new rust.LroFinalResultStrategyOriginalUri()
    );
    method.returns = new rust.Result(
      crate,
      new rust.Poller(crate, new rust.Response(crate, statusModel, 'JsonFormat'))
    );
    method.statusCodes = [];
    client.methods.push(method);

    const clientContent = getClientContent(crate, 'generated/clients/widget_client.rs');

    strictEqual(clientContent.includes('struct WidgetClientBeginDeleteMonitor {'), false);
    strictEqual(clientContent.includes('let poller_status:'), false);
    strictEqual(clientContent.includes('let res: DeleteStatus = json::from_json(&body)?;'), true);
    strictEqual(clientContent.includes('let poller_status = res.status();'), true);
    strictEqual(clientContent.includes('Ok(match poller_status {'), true);
  });
});
