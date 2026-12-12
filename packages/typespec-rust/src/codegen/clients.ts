/*---------------------------------------------------------------------------------------------
*  Copyright (c) Microsoft Corporation. All rights reserved.
*  Licensed under the MIT License. See License.txt in the project root for license information.
*--------------------------------------------------------------------------------------------*/

// cspell: ignore conv

import { emitHeaderTraitDocExample } from './docTests.js';
import { CodegenError } from './errors.js';
import * as helpers from './helpers.js';
import queryString from 'query-string';
import { Use } from './use.js';
import * as rust from '../codemodel/index.js';
import * as utils from '../utils/utils.js';
import { emitFakeCapture } from './fakes.js';
import { methodParameters, requiredConstructorParameters, supplementalEndpoint } from './parameters.js';
import { getFieldDeserializer, getSerDeRename } from './models.js';

/** the client modules */
export interface ClientModules {
  /** the list of client modules */
  modules: Array<helpers.Module>;

  /** the client method options module */
  options?: helpers.Module;
}

/**
 * emits the content for all client files
 * 
 * @param module the module for which to emit clients
 * @returns client content or undefined if the module contains no clients
 */
export function emitClients(module: rust.ModuleContainer): ClientModules | undefined {
  if (module.clients.length === 0) {
    return undefined;
  }

  // returns true if the client options type needs to explicitly implement Default
  const clientOptionsImplDefault = function (constructable: rust.ClientConstruction): boolean {
    // only implement Default when there's more than one field (i.e. more than just client_options)
    // and the field(s) contain a client default value.
    if (constructable.suppressed === 'yes') {
      return false;
    }
    const optionsType = constructable.options.type;
    return optionsType.fields.length > 1 && optionsType.fields.some((field) => {
      return field.name !== 'client_options' && field.defaultValue !== undefined;
    });
  };

  const clientModules = new Array<helpers.Module>();

  // emit the clients, one file per client
  for (const client of module.clients) {
    const use = new Use(module, 'clients');
    const indent = new helpers.indentation();

    let body = helpers.formatDocComment(client.docs);
    use.add('azure_core', 'tracing');
    body += '#[tracing::client]\n';
    body += `pub struct ${client.name} {\n`;
    for (const field of client.fields) {
      use.addForType(field.type);
      body += `${indent.get()}${helpers.emitVisibility(field.visibility)}${field.name}: ${helpers.getTypeDeclaration(field.type)},\n`;
    }
    body += '}\n\n'; // end client

    if (client.constructable && client.constructable.suppressed !== 'yes') {
      // if client options doesn't require an impl for Default then just derive it
      let deriveDefault = 'Default, ';
      if (clientOptionsImplDefault(client.constructable)) {
        deriveDefault = '';
      }
      body += helpers.formatDocComment(client.constructable.options.type.docs);
      use.add('azure_core::fmt', 'SafeDebug');
      body += `#[derive(Clone, ${deriveDefault}SafeDebug)]\n`;
      body += `pub struct ${client.constructable.options.type.name}`;
      if (client.constructable.options.type.fields.length > 0) {
        body += ' {\n';
        for (const field of client.constructable.options.type.fields) {
          use.addForType(field.type);
          body += helpers.formatDocComment(field.docs);
          body += `${indent.get()}${helpers.emitVisibility(field.visibility)}${field.name}: ${helpers.getTypeDeclaration(field.type)},\n`;
        }
        body += '}\n\n'; // end client options
      } else {
        body += ';\n\n';
      }
    }

    body += `impl ${client.name} {\n`;

    if (client.constructable && client.constructable.suppressed === 'no') {
      // this is an instantiable client, so we need to emit client options and constructors
      use.add('azure_core', 'Result');

      for (let i = 0; i < client.constructable.constructors.length; ++i) {
        const constructor = client.constructable.constructors[i];
        body += `${indent.get()}${helpers.formatDocComment(constructor.docs)}`;
        const paramsDocs = getParamsBlockDocComment(indent, constructor);
        if (paramsDocs) {
          body += paramsDocs;
        }
        body += `${indent.get()}#[tracing::new("${client.languageIndependentName}")]\n`;
        body += `${indent.get()}pub fn ${constructor.name}(${getConstructorParamsSig(constructor.params, client.constructable.options, use)}) -> Result<Self> {\n`;
        body += `${indent.get()}let options = options.unwrap_or_default();\n`;
        const crate = helpers.getCrate(module);
        let hasAuthPolicy: boolean;
        if (crate.type === 'azure-arm') {
          use.add('azure_core', 'Error');
          use.add('azure_core::error', 'ErrorKind');
          use.add('azure_core::cloud::resource_manager', 'CloudConfigurationExt as _');
          use.add('azure_core::http::policies', 'auth::BearerTokenAuthorizationPolicy', 'Policy');
          body += `${indent.push().get()}let cloud = options.client_options.cloud.as_deref().unwrap_or_default();\n`;
          body += `${indent.get()}let endpoint = cloud.endpoint().ok_or_else(|| Error::new(ErrorKind::Other, "missing Resource Manager endpoint"))?;\n`;
          body += `${indent.get()}let endpoint = Url::parse(endpoint)?;\n`;
          body += `${indent.get()}let scope = cloud.default_scope()?.into_owned();\n`;
          body += `${indent.get()}let auth_policy: Arc<dyn Policy> = Arc::new(BearerTokenAuthorizationPolicy::new(credential, vec![scope]).with_options((&options.client_options).into()));\n`;
          hasAuthPolicy = true;
        } else {
          // by convention, the endpoint param is always the first ctor param
          const endpointParamName = constructor.params[0].name;
          body += `${indent.push().get()}let ${client.constructable.endpoint ? 'mut ' : ''}${endpointParamName} = Url::parse(${endpointParamName})?;\n`;
          body += `${indent.get()}${helpers.buildIfBlock(indent, {
            condition: `!${endpointParamName}.scheme().starts_with("http")`,
            body: (indent) => `${indent.get()}return Err(azure_core::Error::with_message(azure_core::error::ErrorKind::Other, format!("{${endpointParamName}} must use http(s)")));\n`,
          })}`

          body += supplementalEndpoint(indent, endpointParamName, client.constructable.endpoint);

          // if there's a credential param, create the necessary auth policy
          const authPolicy = getAuthPolicy(constructor, use);
          if (authPolicy) {
            body += `${indent.get()}${authPolicy}\n`;
          }
          hasAuthPolicy = authPolicy !== undefined;
        }
        body += `${indent.get()}Ok(Self {\n`;

        indent.push();

        // propagate the required client params to the initializer
        // NOTE: we do this on a sorted copy of the client params as we must preserve their order.
        // exclude endpoint params as they aren't propagated to clients (they're consumed when creating the complete endpoint)
        const sortedParams = [...constructor.params]
          .filter((each) => each.kind !== 'clientSupplementalEndpoint' && each.kind !== 'clientCredential')
          .sort((a: rust.ClientParameter, b: rust.ClientParameter) => { return utils.sortAscending(a.name, b.name); });

        // for ARM, explicitly add the endpoint field (derived from cloud config, not a ctor param)
        if (crate.type === 'azure-arm') {
          body += `${indent.get()}endpoint,\n`;
        }

        for (const param of sortedParams) {
          if (param.optional) {
            continue;
          }

          if (!client.fields.find((v: rust.StructField) => { return v.name === param.name; })) {
            throw new CodegenError('InternalError', `didn't find field in client ${client.name} for param ${param.name}`);
          }

          // by convention, the param field and param name are the
          // same so we can use shorthand initialization syntax
          body += `${indent.get()}${param.name},\n`;
        }

        // propagate any optional client params to the client initializer
        for (const param of sortedParams) {
          if (!param.optional) {
            continue;
          }

          if (!client.fields.find((v: rust.StructField) => { return v.name === param.name; })) {
            throw new CodegenError('InternalError', `didn't find field in client ${client.name} for param ${param.name}`);
          }

          if (!client.constructable.options.type.fields.find((v: rust.StructField) => { return v.name === param.name; })) {
            throw new CodegenError('InternalError', `didn't find field in client options ${client.constructable.options.type.name} for optional param ${param.name}`);
          }

          body += `${indent.get()}${param.name}: options.${param.name},\n`;
        }

        body += `${indent.get()}pipeline: Pipeline::new(\n`;
        body += `${indent.push().get()}option_env!("CARGO_PKG_NAME"),\n`;
        body += `${indent.get()}option_env!("CARGO_PKG_VERSION"),\n`;
        body += `${indent.get()}options.client_options,\n`;
        body += `${indent.get()}Vec::default(),\n`;
        body += `${indent.get()}${hasAuthPolicy ? 'vec![auth_policy]' : 'Vec::default()'}, None,\n`;
        body += `${indent.pop().get()}),\n`; // end Pipeline::new
        body += `${indent.pop().get()}})\n`; // end Ok
        body += `${indent.pop().get()}}\n`; // end constructor

        // ensure extra new-line between ctors and/or client methods
        if (i + 1 < client.constructable.constructors.length || client.methods.length > 0) {
          body += '\n';
        }
      }
    }

    // emit the endpoint method before the rest of the methods.
    // we don't model this as the implementation isn't dynamic.
    if (!client.omitEndpointMethod) {
      body += `${indent.get()}/// Returns the [\`Url\`] associated with this client.\n`;
      body += `${indent.get()}pub fn endpoint(&self) -> &Url {\n`;
      body += `${indent.push().get()}&self.${client.endpoint.name}\n`;
      body += `${indent.pop().get()}}\n\n`;
    }

    const crate = helpers.getCrate(module);

    for (let i = 0; i < client.methods.length; ++i) {
      const method = client.methods[i];
      const returnType = helpers.getTypeDeclaration(method.returns);
      let async = '';
      // NOTE: when methodBody is called, the starting indentation
      // will be correct for the current scope, so there's no need
      // for the callee to indent right away.
      let methodBody: (indentation: helpers.indentation) => string;
      use.addForType(method.returns);
      let isPublicApi = false;
      let isSubclientNew = false;
      switch (method.kind) {
        case 'async':
          isPublicApi = true;
          async = 'async ';
          methodBody = (indentation: helpers.indentation): string => {
            return getAsyncMethodBody(indentation, use, client, method);
          };
          break;
        case 'pageable':
          isPublicApi = true;
          methodBody = (indentation: helpers.indentation): string => {
            return getPageableMethodBody(indentation, use, client, method);
          };
          break;
        case 'lro':
          isPublicApi = true;
          methodBody = (indentation: helpers.indentation): string => {
            return getLroMethodBody(crate, indentation, use, client, method);
          };
          break;
        case 'clientaccessor':
          isSubclientNew = true;
          methodBody = (indentation: helpers.indentation): string => {
            return getClientAccessorMethodBody(indentation, client, method);
          };
          break;
      }
      body += `${indent.get()}${helpers.formatDocComment(method.docs)}`;
      const paramsDocs = getParamsBlockDocComment(indent, method);
      if (paramsDocs) {
        body += paramsDocs;
      }

      // client accessors will never have response headers
      if (method.kind !== 'clientaccessor' && method.responseHeaders) {
        body += getHeaderTraitDocComment(indent, module, method);
      }

      const paramsInfo = getMethodParamsCountAndSig(method, use);
      body += helpers.emitAllowTooManyArguments(paramsInfo.count, indent);

      if (isPublicApi) {
        body += `${indent.get()}#[tracing::function("${method.languageIndependentName}")]\n`;
      } else if (isSubclientNew) {
        body += `${indent.get()}#[tracing::subclient]\n`;
      }

      body += `${indent.get()}${helpers.emitVisibility(method.visibility)}${async}fn ${method.name}(${paramsInfo.sig}) -> ${returnType} {\n`;
      body += `${indent.push().get()}${methodBody(indent)}\n`;
      body += `${indent.pop().get()}}\n`; // end method
      if (i + 1 < client.methods.length) {
        body += '\n';
      }
    }

    body += '}\n\n'; // end client impl

    // Emit pub(crate) const declarations for fields with default value constants.
    //
    // These constants are ALWAYS emitted, even when the options type is suppressed.
    // In SDK crates with suppressed options, SDK authors need these constants to
    // reference TypeSpec-defined default values (e.g., api-version) in their
    // hand-authored Default impl. Suppressing them would force hardcoding.
    //
    // Visibility design:
    // - Non-suppressed: constant is referenced by the generated Default impl, so
    //   it's alive and no dead_code suppression is needed.
    // - Suppressed: the generated options type doesn't exist — SDK authors provide
    //   their own. The constant is a convenience they SHOULD use, but may not.
    //   #[allow(dead_code)] is appropriate here (parallels std library patterns).
    if (client.constructable) {
      const isSuppressed = client.constructable.suppressed === 'yes';
      for (const field of client.constructable.options.type.fields) {
        if (field.defaultValueConstant) {
          if (isSuppressed) {
            // Plain text doc comment — the options type doesn't exist when suppressed,
            // so intra-doc links would be broken.
            body += `/// Default value for \`${client.constructable.options.type.name}::${field.name}\`.\n`;
            body += `///\n`;
            body += `/// This constant is available for SDK authors to use in hand-authored code.\n`;
            body += `/// When the options type is suppressed (via \`@access(Access.internal)\`), the\n`;
            body += `/// SDK author provides a custom options type and should reference this constant\n`;
            body += `/// in their \`Default\` implementation rather than hardcoding the value.\n`;
            body += `#[allow(dead_code)]\n`;
          } else {
            // Intra-doc link — the options type exists and the link resolves.
            body += `/// Default value for [\`${client.constructable.options.type.name}::${field.name}\`].\n`;
          }
          body += `pub(crate) const ${field.defaultValueConstant.name}: &str = "${field.defaultValueConstant.value}";\n\n`;
        }
      }
    }

    // only implement Default when there's more than one field.
    // for the single-case field we just derive Default.
    if (client.constructable && clientOptionsImplDefault(client.constructable)) {
      // emit default trait impl for client options type
      const clientOptionsType = client.constructable.options;
      body += `impl Default for ${clientOptionsType.type.name} {\n`;
      body += `${indent.get()}fn default() -> Self {\n`;
      body += `${indent.push().get()}Self {\n`;
      indent.push();
      for (const field of clientOptionsType.type.fields) {
        if (field.defaultValue) {
          body += `${indent.get()}${field.name}: ${field.defaultValue},\n`;
        } else {
          const initValue = field.type.kind === 'option' ? 'None' : `${helpers.getTypeDeclaration(field.type)}::default()`;
          body += `${indent.get()}${field.name}: ${initValue},\n`;
        }
      }
      body += `${indent.pop().get()}}\n`;
      body += `${indent.pop().get()}}\n`;
      body += '}\n\n'; // end impl
    }

    body += '\n';

    // add using for method_options as required
    for (const method of client.methods) {
      if (method.kind !== 'clientaccessor') {
        // client method options types are always in the same module as their client method
        use.add(`${utils.buildImportPath(client.module, client.module)}::models`, method.options.type.type.name);

        // add imports for parameter group types
        const seenGroups = new Set<string>();
        for (const param of method.params) {
          if (param.group && !seenGroups.has(param.group.type.name)) {
            seenGroups.add(param.group.type.name);
            use.add(`${utils.buildImportPath(client.module, client.module)}::models`, param.group.type.name);
          }
        }
      }
    }

    let content = helpers.contentPreamble();
    content += use.text();
    content += body;

    const clientMod = utils.deconstruct(client.name).join('_');
    clientModules.push({
      name: clientMod,
      content: content,
      visibility: 'pubUse',
    });
  }

  return {
    modules: clientModules,
    options: getMethodOptions(module),
  };
}

function getMethodOptions(module: rust.ModuleContainer): helpers.Module | undefined {
  const use = new Use(module, 'modelsOther');
  const indent = new helpers.indentation();
  const visTracker = new helpers.VisibilityTracker();

  // collect all struct blocks so they can be sorted by name
  const structBlocks: Array<{ name: string; body: string }> = [];

  for (const client of module.clients) {
    for (const method of client.methods) {
      if (method.kind === 'clientaccessor') {
        continue;
      }

      // method options struct
      let block = '';
      const optionsStruct = method.options.type.type;
      block += helpers.formatDocComment(optionsStruct.docs);
      use.add('azure_core::fmt', 'SafeDebug');
      block += '#[derive(Clone, Default, SafeDebug)]\n';
      block += `${helpers.emitVisibility(optionsStruct.visibility)}struct ${helpers.getTypeDeclaration(optionsStruct)} {\n`;
      visTracker.update(optionsStruct.visibility);
      for (let i = 0; i < optionsStruct.fields.length; ++i) {
        const field = optionsStruct.fields[i];
        use.addForType(field.type);
        const fieldDocs = helpers.formatDocComment(field.docs);
        if (fieldDocs.length > 0) {
          block += `${indent.get()}${fieldDocs}`;
        }
        let visibilityToEmit = field.visibility;
        // if the method has less visibility than the field, prefer that
        if (method.visibility === 'pubCrate') {
          visibilityToEmit = method.visibility;
        }
        block += `${indent.get()}${helpers.emitVisibility(visibilityToEmit)}${field.name}: ${helpers.getTypeDeclaration(field.type)},\n`;
        if (i + 1 < optionsStruct.fields.length) {
          block += '\n';
        }
      }
      block += '}\n';

      if (method.kind === 'pageable' || method.kind === 'lro') {
        block += '\n';
        block += `impl ${helpers.getTypeDeclaration(optionsStruct, 'anonymous')} {\n`;
        const wrappedTypeName = helpers.wrapInBackTicks(helpers.getTypeDeclaration(optionsStruct, 'omit'));
        block += `${indent.get()}/// Transforms this [${wrappedTypeName}] into a new [${wrappedTypeName}] that owns the underlying data, cloning it if necessary.\n`;
        block += `${indent.get()}pub fn into_owned(self) -> ${optionsStruct.name}<'static> {\n`;
        block += `${indent.push().get()}${optionsStruct.name} {\n`;
        indent.push();
        for (const field of optionsStruct.fields) {
          if (field.type.kind === 'clientMethodOptions' || field.type.kind === 'pagerOptions' || field.type.kind === 'pollerOptions') {
            block += `${indent.get()}${field.name}: ${field.type.name} {\n`;
            block += `${indent.push().get()}context: self.${field.name}.context.into_owned(),\n`;
            block += `${indent.get()}..self.${field.name}\n`;
            block += `${indent.pop().get()}},\n`;
            continue;
          }
          block += `${indent.get()}${field.name}: self.${field.name},\n`;
        }
        block += `${indent.pop().get()}}\n`;
        block += `${indent.pop().get()}}\n`;
        block += '}\n';
      }

      structBlocks.push({ name: optionsStruct.name, body: block });

      // parameter group structs
      const seenGroups = new Set<rust.ParameterGroup<rust.Struct>>();
      for (const param of method.params) {
        if (param.group) {
          seenGroups.add(param.group);
        }
      }

      for (const group of seenGroups) {
        const groupParams = method.params.filter(p => p.group === group);
        let groupBlock = '';
        groupBlock += helpers.formatDocComment(group.type.docs);
        use.add('azure_core::fmt', 'SafeDebug');
        groupBlock += '#[derive(Clone, SafeDebug)]\n';
        groupBlock += `${helpers.emitVisibility(group.type.visibility)}struct ${group.type.name}${group.type.lifetime ? `<${group.type.lifetime.name}>` : ''} {\n`;
        visTracker.update(group.type.visibility);
        for (let i = 0; i < groupParams.length; i++) {
          const field = groupParams[i];
          use.addForType(field.type);
          const fieldDocs = helpers.formatDocComment(field.docs);
          if (fieldDocs.length > 0) {
            if (i > 0) {
              groupBlock += '\n';
            }
            groupBlock += `${indent.get()}${fieldDocs}`;
          }
          groupBlock += `${indent.get()}${helpers.emitVisibility(group.type.visibility)}${field.name}: ${helpers.getTypeDeclaration(field.type)},\n`;
        }
        groupBlock += '}\n';
        structBlocks.push({ name: group.type.name, body: groupBlock });
      }
    }
  }

  structBlocks.sort((a, b) => utils.sortAscending(a.name, b.name));
  const body = structBlocks.map((b) => b.body).join('\n');

  if (body === '') {
    // client is top-level only, no methods just accessors
    return undefined;
  }

  let content = helpers.contentPreamble();
  content += use.text();
  content += body;

  return {
    name: 'method_options',
    content: content,
    visibility: visTracker.get(),
  };
}

/**
 * builds the block of doc comments for a callable's parameters.
 * if the callable has no parameters, undefined is returned.
 * 
 * @param indent the indentation helper currently in scope
 * @param callable the callable containing parameters to document
 * @returns the parameters doc comments or undefined
 */
function getParamsBlockDocComment(indent: helpers.indentation, callable: rust.Constructor | rust.MethodType): string | undefined {
  const formatParamBullet = function (paramName: string): string {
    return `* ${helpers.wrapInBackTicks(paramName)} - `;
  };

  let paramsContent = '';
  const documentedGroups = new Set<string>();
  for (const param of callable.params) {
    if ('group' in param && param.group) {
      // required parameter group appears as a single param in the method sig
      const group = param.group;
      if (!documentedGroups.has(group.name)) {
        documentedGroups.add(group.name);
        paramsContent += helpers.formatDocComment(group.docs, false, formatParamBullet(group.name), indent);
      }
      continue;
    }

    let optional = false;
    if ('optional' in param) {
      optional = param.optional;
    }

    let location: rust.ParameterLocation = 'method';
    if ('location' in param) {
      location = param.location;
    }

    if (optional || param.type.kind === 'enumValue' || param.type.kind === 'literal' || location === 'client') {
      // none of these are in the method sig so skip them
      continue;
    }

    paramsContent += helpers.formatDocComment(param.docs, false, formatParamBullet(param.name), indent);
  }

  if (callable.kind === 'constructor') {
    paramsContent += helpers.formatDocComment({ summary: 'Optional configuration for the client.' }, false, formatParamBullet('options'), indent);
  } else if (callable.kind !== 'clientaccessor') {
    paramsContent += helpers.formatDocComment({ summary: 'Optional parameters for the request.' }, false, formatParamBullet('options'), indent);
  }

  if (paramsContent.length === 0) {
    return undefined;
  }

  let paramsBlock = `${indent.get()}///\n`;
  paramsBlock += `${indent.get()}/// # Arguments\n`;
  paramsBlock += `${indent.get()}///\n`;
  paramsBlock += paramsContent;

  return paramsBlock;
}

/**
 * creates the parameter signature for a client constructor
 * e.g. "foo: i32, bar: String, options: ClientOptions"
 * 
 * @param params the params to include in the signature. can be empty
 * @param options the client options type. will always be the last parameter
 * @param use the use statement builder currently in scope
 * @returns the client constructor params sig
 */
function getConstructorParamsSig(params: Array<rust.ClientParameter>, options: rust.ClientOptions, use: Use): string {
  const paramsSig = new Array<string>();
  for (const param of requiredConstructorParameters(params)) {
    use.addForType(param.type);
    paramsSig.push(`${param.name}: ${helpers.getTypeDeclaration(param.type)}`);
  }
  paramsSig.push(`options: ${helpers.getTypeDeclaration(options)}`);
  return paramsSig.join(', ');
}

/**
 * creates the parameter signature for a client method
 * e.g. "foo: i32, bar: String, options: MethodOptions".
 * also returns the number of parameters in the sig.
 * 
 * @param method the Rust method for which to create the param sig
 * @param use the use statement builder currently in scope
 * @returns the method params count and sig
 */
function getMethodParamsCountAndSig(method: rust.MethodType, use: Use): { count: number, sig: string } {
  const paramsSig = new Array<string>();
  paramsSig.push(formatParamTypeName(method.self));

  let count = 1; // self
  if (method.kind === 'clientaccessor') {
    // client accessor params don't have a concept
    // of optionality nor do they contain literals
    for (const param of method.params) {
      use.addForType(param.type);
      paramsSig.push(`${param.name}: ${formatParamTypeName(param)}`);
      ++count;
    }
  } else {
    for (const param of method.params) {
      const paramType = helpers.unwrapType(param.type);
      if (!param.group && paramType.kind === 'enumValue') {
        use.addForType(paramType.type);
      }
    }
    for (const param of methodParameters(method)) {
      use.addForType(param.type);
      const grouped = method.params.some(p => p.group?.name === param.name);
      paramsSig.push(`${param.name}: ${param.mut ? 'mut ' : ''}${helpers.getTypeDeclaration(param.type, grouped ? 'anonymous' : undefined)}`);
      ++count;
    }

    paramsSig.push(`${method.options.name}: ${helpers.getTypeDeclaration(method.options.type, 'anonymous')}`);
    ++count;
  }

  return { count: count, sig: paramsSig.join(', ') };
}

/**
 * returns documentation for header trait access if the method has response headers.
 * 
 * @param indent the current indentation level
 * @param module the module to which method belongs
 * @param method the method for which to generate header trait documentation
 * @returns the header trait documentation or empty string if not applicable
 */
function getHeaderTraitDocComment(indent: helpers.indentation, module: rust.ModuleContainer, method: ClientMethod): string {
  if (!method.responseHeaders) {
    return '';
  }

  const traitName = method.responseHeaders.name;
  let headerDocs = `${indent.get()}///\n`;
  headerDocs += `${indent.get()}/// ## Response Headers\n`;
  headerDocs += `${indent.get()}///\n`;
  let returnType: string;
  let returnTypePath: string;
  switch (method.returns.type.kind) {
    case 'asyncResponse':
    case 'response':
      returnType = method.returns.type.name;
      returnTypePath = `azure_core::http::${returnType}`;
      break;
    case 'responseUnion':
      returnType = method.returns.type.name;
      returnTypePath = `${utils.buildImportPath(module, module)}::models::${returnType}`;
      break;
    default:
      // for pagers/pollers we want their generic type argument type name
      returnType = method.returns.type.type.name;
      returnTypePath = method.returns.type.type.kind === 'responseUnion'
        ? `${utils.buildImportPath(module, module)}::models::${returnType}`
        : `azure_core::http::${returnType}`;
      break;
  }
  headerDocs += `${indent.get()}/// The returned [${helpers.wrapInBackTicks(returnType)}](${returnTypePath}) implements the [${helpers.wrapInBackTicks(traitName)}] trait, which provides\n`;
  headerDocs += `${indent.get()}/// access to response headers. For example:\n`;
  headerDocs += `${indent.get()}///\n`;
  headerDocs += emitHeaderTraitDocExample(method.responseHeaders, indent);
  headerDocs += `${indent.get()}///\n`;
  headerDocs += `${indent.get()}/// ### Available headers\n`;

  // List all available headers
  for (const header of method.responseHeaders.headers) {
    headerDocs += `${indent.get()}/// * [${helpers.wrapInBackTicks(header.name)}()](${utils.buildImportPath(module, module)}::models::${traitName}::${header.name}) - ${header.header}\n`;
  }

  headerDocs += `${indent.get()}///\n`;
  headerDocs += `${indent.get()}/// [${helpers.wrapInBackTicks(traitName)}]: ${utils.buildImportPath(module, module)}::models::${traitName}\n`;

  return headerDocs;
}

/**
 * returns the auth policy instantiation code if the ctor contains a credential param.
 * the policy will be a local var named auth_policy.
 * 
 * @param ctor the constructor for which to instantiate an auth policy
 * @param use the use statement builder currently in scope
 * @returns the auth policy instantiation code or undefined if not required
 */
function getAuthPolicy(ctor: rust.Constructor, use: Use): string | undefined {
  for (const param of ctor.params) {
    const arcTokenCred = utils.asTypeOf<rust.TokenCredential>(param.type, 'tokenCredential', 'arc');
    if (arcTokenCred) {
      use.add('azure_core::http::policies', 'auth::BearerTokenAuthorizationPolicy', 'Policy');
      const scopes = new Array<string>();
      for (const scope of arcTokenCred.scopes) {
        scopes.push(`"${scope}"`);
      }
      return `let auth_policy: Arc<dyn Policy> = Arc::new(BearerTokenAuthorizationPolicy::new(credential, vec![${scopes.join(', ')}]).with_options((&options.client_options).into()));`;
    }
  }
  return undefined;
}

/**
 * returns the complete text for the provided parameter's type
 * e.g. self, &String, mut SomeStruct
 * 
 * @param param the parameter for which to create the
 * @returns the parameter's type declaration
 */
function formatParamTypeName(param: rust.MethodParameter | rust.Parameter | rust.Self): string {
  let format = '';
  if ((<rust.Self>param).ref === true) {
    format = '&';
  }
  if (param.mut) {
    format += 'mut ';
  }
  if ((<rust.MethodParameter>param).kind) {
    const methodParam = <rust.MethodParameter>param;
    const paramType = methodParam.kind === 'partialBody' ? methodParam.paramType : methodParam.type;
    format += helpers.getTypeDeclaration(paramType);
  } else if ((<rust.Parameter>param).type) {
    const methodParam = <rust.Parameter>param;
    format += helpers.getTypeDeclaration(methodParam.type);
  } else {
    // the rust.Self case
    format += param.name;
  }
  return format;
}

/**
 * constructs the body for a client accessor method
 * 
 * @param indent the indentation helper currently in scope
 * @param clientAccessor the client accessor for which to construct the body
 * @returns the contents of the method body
 */
function getClientAccessorMethodBody(indent: helpers.indentation, client: rust.Client, clientAccessor: rust.ClientAccessor): string {
  let body = `${clientAccessor.returns.name} {\n`;
  const initFields = new Array<string>();
  for (const param of clientAccessor.params) {
    // by convention, the client accessor params have the
    // same name as their corresponding client fields. so
    // we can use short-hand initialization notation
    initFields.push(param.name);
  }

  // accessor params and client fields are mutually exclusive
  // so we don't need to worry about potentials for duplication.
  for (const field of client.fields) {
    // it's possible for child clients to not contain all fields of the parent
    if (clientAccessor.returns.fields.find((e) => e.name === field.name)) {
      initFields.push(`${field.name}: self.${field.name}${nonCopyableType(field.type) ? '.clone()' : ''}`);
    } else {
      // by convention the fields propagated from parent to child have the same name.
      // there is an edge-case though for multi-client where the parent client contains
      // multiple api-version params, one per child client. in this case, the param
      // names include the client name as a prefix to disambiguate them. we check for
      // that case here.
      const disambiguatedField = clientAccessor.returns.fields.find((e) => utils.deduplicateClientFieldName(clientAccessor.returns, e.name) === field.name);
      if (disambiguatedField) {
        initFields.push(`${disambiguatedField.name}: self.${field.name}${nonCopyableType(field.type) ? '.clone()' : ''}`);
      }
    }
  }

  // sort the fields as the fields in the client are also sorted
  initFields.sort();
  indent.push();
  for (const initField of initFields) {
    body += `${indent.get()}${initField},\n`;
  }
  body += `${indent.pop().get()}}`;
  return body;
}

type ClientMethod = rust.AsyncMethod | rust.PageableMethod | rust.LroMethod;
type HeaderParamType = rust.HeaderCollectionParameter | rust.HeaderHashMapParameter | rust.HeaderScalarParameter;
type PathParamType = rust.PathCollectionParameter | rust.PathHashMapParameter | rust.PathScalarParameter;
type QueryParamType = rust.QueryCollectionParameter | rust.QueryHashMapParameter | rust.QueryScalarParameter;
type ApiVersionParamType = rust.HeaderScalarParameter | rust.QueryScalarParameter;

/** groups method parameters based on their kind */
interface MethodParamGroups {
  /** the api version parameter if applicable */
  apiVersion?: ApiVersionParamType;

  /** the body parameter if applicable */
  body?: rust.BodyParameter;

  /** header parameters. can be empty */
  header: Array<HeaderParamType>;

  /** partial body parameters. can be empty */
  partialBody: Array<rust.PartialBodyParameter>;

  /** path parameters. can be empty */
  path: Array<PathParamType>;

  /** query parameters. can be empty */
  query: Array<QueryParamType>;
}

/**
 * enumerates method parameters and returns them based on groups
 * 
 * @param method the method containing the parameters to group
 * @returns the groups parameters
 */
function getMethodParamGroup(method: ClientMethod): MethodParamGroups {
  // collect and sort all the header/path/query params
  let apiVersionParam: ApiVersionParamType | undefined;
  const headerParams = new Array<HeaderParamType>();
  const pathParams = new Array<PathParamType>();
  const queryParams = new Array<QueryParamType>();
  const partialBodyParams = new Array<rust.PartialBodyParameter>();
  for (const param of method.params) {
    switch (param.kind) {
      case 'headerScalar':
      case 'headerCollection':
      case 'headerHashMap':
        headerParams.push(param);
        break;
      case 'partialBody':
        partialBodyParams.push(param);
        break;
      case 'pathScalar':
      case 'pathCollection':
      case 'pathHashMap':
        pathParams.push(param);
        break;
      case 'queryScalar':
      case 'queryCollection':
      case 'queryHashMap':
        queryParams.push(param);
        break;
    }
    if ((param.kind === 'headerScalar' || param.kind === 'queryScalar') && param.isApiVersion) {
      apiVersionParam = param;
    }
  }

  headerParams.sort((a: HeaderParamType, b: HeaderParamType) => { return utils.sortAscending(a.header, b.header); });
  pathParams.sort((a: PathParamType, b: PathParamType) => { return utils.sortAscending(a.segment, b.segment); });
  queryParams.sort((a: QueryParamType, b: QueryParamType) => { return utils.sortAscending(a.key, b.key); });

  let bodyParam: rust.BodyParameter | undefined;
  for (const param of method.params) {
    if (param.kind === 'body') {
      if (bodyParam) {
        throw new CodegenError('InternalError', `method ${method.name} has multiple body parameters`);
      }
      bodyParam = param;
    }
  }

  return {
    apiVersion: apiVersionParam,
    body: bodyParam,
    header: headerParams,
    partialBody: partialBodyParams,
    path: pathParams,
    query: queryParams,
  };
}

/**
 * wraps the code emitted by setter in a presence check
 * if the parameter is optional, else the value of setter is returned.
 * 
 * NOTE: for optional non-constant params, we'll create a local named param.name.
 * setter MUST reference by param.name so it works for optional and required params.
 * 
 * @param indent the indentation helper currently in scope
 * @param param the parameter to which the contents of setter apply
 * @param setter the callback that emits the code to read from a param var
 * @param optionsPrefix Syntax to access the options structure, including the dot
 * @returns 
 */
function getParamValueHelper(indent: helpers.indentation, param: rust.MethodParameter, setter: () => string, optionsPrefix: string = 'options.'): string {
  if (param.optional && param.type.kind !== 'literal') {
    let asRefOrClone = ''; // Empty value is ok as well, depending on what is needed.
    if (param.type.kind === 'requestContent') {
      asRefOrClone = '.clone()';
    } else if (nonCopyableType(param.type) || isEnumString(param.type)) {
      asRefOrClone = '.as_ref()';
    }
    // optional params are in the unwrapped options local var
    const paramRef = `${param.location === 'client' ? 'self.' : optionsPrefix}${param.name}`;
    const op = indent.get() + helpers.buildIfBlock(indent, {
      condition: param.type.kind === 'enumValue' ? `${paramRef}.is_some()` : `let Some(${param.name}) = ${paramRef}${asRefOrClone}`,
      body: setter,
    });
    return op + '\n';
  }
  return setter();
}

/**
 * emits the code for building the request URL.
 * 
 * @param indent the indentation helper currently in scope
 * @param use the use statement builder currently in scope
 * @param method the method for which we're building the body
 * @param paramGroups the param groups for the provided method
 * @param urlVarName the name of the var that contains the azure_core::Url
 * @returns the URL construction code
 */
function constructUrl(indent: helpers.indentation, use: Use, method: ClientMethod, paramGroups: MethodParamGroups, urlVarName: string): string {
  // for paths that contain query parameters, we must set the query params separately.
  // including them in the call to set_path() causes the chars to be path-escaped.
  const pathChunks = method.httpPath.split('?');
  if (pathChunks.length > 2) {
    throw new CodegenError('InternalError', 'too many HTTP path chunks');
  }

  let body = '';

  // if path is just "/" or empty, no need to set it again, we're already there
  if (pathChunks[0] !== '/' && pathChunks[0] !== '') {
    use.add('azure_core::http', 'UrlExt');
    let path = `"${pathChunks[0]}"`;
    if (paramGroups.path.length === 0) {
      // no path params, just a static path
      body += `${indent.get()}${urlVarName}.append_path(${path});\n`;
    } else if (paramGroups.path.length === 1 && pathChunks[0] === `{${paramGroups.path[0].segment}}`) {
      // for a single path param (i.e. "{foo}") we can directly join the path param's value
      const pathParam = paramGroups.path[0];
      body += `${indent.get()}${urlVarName}.append_path(${getHeaderPathQueryParamValue(use, pathParam, true, false)});\n`;
    } else {
      // we have path params that need to have their segments replaced with the param values
      const pathVarName = helpers.getUniqueVarName(method.params, ['path', 'path_var']);
      body += `${indent.get()}let mut ${pathVarName} = String::from(${path});\n`;

      for (const pathParam of paramGroups.path) {
        let wrapSortedVec: (s: string) => string = (s) => s;
        let paramExpression: string;
        if (pathParam.kind === 'pathHashMap') {
          const pathParamRef = qualifiedParamName(pathParam);
          wrapSortedVec = (s) => `${indent.get()}let mut ${pathParam.name} = ${pathParamRef}.iter().collect::<Vec<_>>();\n`
            + `${indent.get()}${pathParam.name}.sort_by_key(|p| p.0);\n${s}`;

          const kEqualsV = '"{k}={v}"';
          const kCommaV = '"{k},{v}"';

          paramExpression = `&${pathParam.name}.iter().map(|(k,v)| `
            + (pathParam.explode
              ? `format!(${kEqualsV})).collect::<Vec<_>>().join(",")`
              : `format!(${kCommaV})).collect::<Vec<_>>().join(",")`);

          switch (pathParam.style) {
            case 'path':
              paramExpression = `&format!("/{}", ${pathParam.name}.iter().map(|(k,v)| `
                + (pathParam.explode
                  ? `format!(${kEqualsV})).collect::<Vec<_>>().join("/"))`
                  : `format!(${kCommaV})).collect::<Vec<_>>().join(","))`);
              break;
            case 'label':
              paramExpression = `&format!(".{}", ${pathParam.name}.iter().map(|(k,v)| `
                + (pathParam.explode
                  ? `format!(${kEqualsV})).collect::<Vec<_>>().join("."))`
                  : `format!(${kCommaV})).collect::<Vec<_>>().join(","))`);
              break;
            case 'matrix':
              paramExpression = pathParam.explode
                ? (`&format!(";{}", ${pathParam.name}.into_iter().map(|(k,v)| `
                  + `format!(${kEqualsV})).collect::<Vec<_>>().join(";"))`)
                : (`&format!(";${pathParam.name}={}", ${pathParam.name}.into_iter().map(|(k,v)| `
                  + `format!(${kCommaV})).collect::<Vec<_>>().join(","))`);
              break;
          }
        } else if (pathParam.kind === 'pathCollection') {
          const pathParamRef = qualifiedParamName(pathParam);
          paramExpression = `&${pathParamRef}.join(",")`;
          switch (pathParam.style) {
            case 'path':
              paramExpression = `&format!("/{}", ${pathParamRef}.join("${pathParam.explode ? '/' : ','}"))`;
              break;
            case 'label':
              paramExpression = `&format!(".{}", ${pathParamRef}.join("${pathParam.explode ? '.' : ','}"))`;
              break;
            case 'matrix':
              paramExpression = `&format!(";${pathParam.name}={}", ${pathParamRef}.join(`
                + `"${pathParam.explode ? `;${pathParam.name}=` : ','}"))`;
              break;
          }
        } else {
          // skip borrowing by default as we borrow from format!()
          paramExpression = getHeaderPathQueryParamValue(use, pathParam, true, true);
          switch (pathParam.style) {
            case 'path':
              paramExpression = `&format!("/{${paramExpression}}")`;
              break;
            case 'label':
              paramExpression = `&format!(".{${paramExpression}}")`;
              break;
            case 'matrix':
              paramExpression = `&format!(";${pathParam.name}={${paramExpression}}")`;
              break;
            default:
              // use default borrowing calculation logic
              paramExpression = getHeaderPathQueryParamValue(use, pathParam, true, false);
          }
        }

        if (pathParam.optional) {
          body += `${indent.get()}${pathVarName} = ${helpers.buildMatch(indent, `options.${pathParam.name}${nonCopyableType(pathParam.type) ? '.as_ref()' : ''}`, [{
            pattern: `Some(${pathParam.name})`,
            body: (indent) => wrapSortedVec(`${indent.get()}${pathVarName}.replace("{${pathParam.segment}}", ${paramExpression})\n`),
          }, {
            pattern: `None`,
            body: (indent) => `${indent.get()}${pathVarName}.replace("{${pathParam.segment}}", "")\n`,
          }])};\n`;
        } else {
          body += wrapSortedVec(`${indent.get()}${pathVarName} = ${pathVarName}.replace("{${pathParam.segment}}", ${paramExpression});\n`);
        }
      }
      path = `&${pathVarName}`;
      body += `${indent.get()}${urlVarName}.append_path(${path});\n`;
    }
  }

  let hasQueryBuilder = false;

  const getQueryBuilder = function (): string {
    hasQueryBuilder = true;
    use.add('azure_core::http', 'UrlExt');
    return `${indent.get()}let mut query_builder = ${urlVarName}.query_builder();\n`;
  };

  if (pathChunks.length === 2) {
    body += getQueryBuilder();
    body += `${indent.get()}query_builder`;
    // set the query params that were in the path
    const qps = queryString.parse(pathChunks[1]);
    for (const qp of Object.keys(qps)) {
      const val = qps[qp];
      if (val) {
        if (typeof val === 'string') {
          body += `.append_pair("${qp}", "${val}")`;
        } else {
          for (const v of val) {
            body += `.append_pair("${qp}", "${v}")`;
          }
        }
      } else {
        body += `.append_key_only("${qp}")`;
      }
    }
    body += ';\n';
  }

  if (paramGroups.query.length > 0 && !hasQueryBuilder) {
    body += getQueryBuilder();
  }

  for (const queryParam of paramGroups.query) {
    if (queryParam.kind === 'queryCollection' && queryParam.format === 'multi') {
      body += getParamValueHelper(indent, queryParam, () => {
        const queryParamRef = qualifiedParamName(queryParam);
        const valueVar = queryParam.name[0];
        let text = `${indent.get()}for ${valueVar} in ${queryParamRef}.iter() {\n`;
        // if queryParam is a &[&str] then we'll need to deref the iterator
        const deref = utils.asTypeOf(queryParam.type, 'str', 'ref', 'slice', 'ref') ? '*' : '';
        text += `${indent.push().get()}query_builder.append_pair("${queryParam.key}", ${deref}${getHeaderPathQueryParamValue(use, queryParam, !queryParam.optional, false, valueVar)});\n`;
        text += `${indent.pop().get()}}\n`;
        return text;
      });
    } else if (queryParam.kind === 'queryHashMap') {
      body += getParamValueHelper(indent, queryParam, () => {
        const queryParamRef = qualifiedParamName(queryParam);
        return (queryParam.explode)
          ? `${indent.get()}for (k, v) in ${queryParamRef}.iter() {\n`
          + `${indent.push().get()}query_builder.append_pair(k.as_str(), v.to_string());\n`
          + `${indent.pop().get()}}\n`
          : `${indent.get()}let mut ${queryParam.name} = ${queryParamRef}.iter().collect::<Vec<_>>();\n`
          + `${indent.get()}${queryParam.name}.sort_by_key(|p| p.0);\n`
          + `${indent.get()}query_builder.set_pair("${queryParam.key}", ${queryParam.name}.iter().map(|(k, v)| format!("{k},{v}")).collect::<Vec<String>>().join(","));\n`;
      });
    } else {
      body += getParamValueHelper(indent, queryParam, () => {
        return `${indent.get()}query_builder.set_pair("${queryParam.key}", ${getHeaderPathQueryParamValue(use, queryParam, !queryParam.optional, false)});\n`;
      });
    }
  }

  if (hasQueryBuilder) {
    body += `${indent.get()}query_builder.build();\n`;
  }

  return body;
}

/**
 * emits the code for setting HTTP headers in a request.
 *
 * @param indent the indentation helper currently in scope
 * @param use the use statement builder currently in scope
 * @param method the method for which we're building the body
 * @param paramGroups the param groups for the provided method
 * @param inClosure indicates if the request is being constructed within a closure (e.g. pageable methods)
 * @param requestVarName name for the request variable
 * @param optionsPrefix Syntax to access the options structure, including the dot
 * @returns the code which sets HTTP headers for the request
 */
function applyHeaderParams(indent: helpers.indentation, use: Use, method: ClientMethod, paramGroups: MethodParamGroups, inClosure: boolean, requestVarName: string, optionsPrefix: string = 'options.'): string {
  let body = '';

  for (const headerParam of paramGroups.header) {
    if (method.kind === 'pageable' && method.strategy?.kind === 'continuationToken' && method.strategy?.requestToken.kind === 'headerScalar' && method.strategy?.requestToken === headerParam) {
      // we have some special handling for the header continuation token.
      // if we have a token value, i.e. from the next page, then use that value.
      // if not, then check if an optional token value was provided.
      body += `${indent.get()}let ${headerParam.name} = ` + helpers.buildMatch(indent, headerParam.name, [
        {
          pattern: `PagerState::More(${headerParam.name})`,
          body: (indent) => `${indent.get()}&Some(${headerParam.name}.into())\n`,
        },
        {
          pattern: 'PagerState::Initial',
          body: (indent) => `${indent.get()}&${optionsPrefix}${headerParam.name}\n`,
        }
      ]) + ';\n';
      body += indent.get() + helpers.buildIfBlock(indent, {
        condition: `let Some(${headerParam.name}) = ${headerParam.name}`,
        body: (indent) => `${indent.get()}${requestVarName}.insert_header("${headerParam.header}", ${headerParam.name});\n`,
      }) + '\n';
      continue;
    }

    if (isOptionalContentTypeHeader(headerParam)) {
      // when the body is optional, the Content-Type header
      // will be set IFF the optional body param is not None.
      // this logic happens elsewhere so we skip it here.
      continue;
    }

    body += getParamValueHelper(indent, headerParam, () => {
      if (headerParam.kind === 'headerHashMap') {
        const headerParamRef = qualifiedParamName(headerParam);
        let setter = `for (k, v) in ${headerParamRef} {\n`;
        setter += `${indent.push().get()}${requestVarName}.insert_header(format!("${headerParam.header}-{k}"), v);\n`;
        setter += `${indent.pop().get()}}\n`;
        return setter;
      }
      return `${indent.get()}${requestVarName}.insert_header("${headerParam.header.toLowerCase()}", ${getHeaderPathQueryParamValue(use, headerParam, !inClosure && !headerParam.optional, false)});\n`;
    }, optionsPrefix);
  }

  return body;
}

/** type guard to determine if headerParam is an optional Content-Type header */
function isOptionalContentTypeHeader(headerParam: HeaderParamType): headerParam is rust.HeaderScalarParameter {
  return headerParam.kind === 'headerScalar' && headerParam.optional && headerParam.header.toLowerCase() === 'content-type';
}

function getOptionalContentTypeParam(paramGroups: MethodParamGroups): rust.HeaderScalarParameter | undefined {
  for (const headerParam of paramGroups.header) {
    if (isOptionalContentTypeHeader(headerParam)) {
      return headerParam;
    }
  }

  return undefined;
}

function constructPartialBodyRequestContent(indent: helpers.indentation, use: Use, paramGroups: MethodParamGroups, inClosure: boolean, bodyVarName: string): string {
  if (paramGroups.partialBody.length === 0) {
    throw new CodegenError('InternalError', 'expected partial body params for request content construction');
  }

  const requestContentType = paramGroups.partialBody[0].type;
  use.addForType(requestContentType);

  let body = `${indent.get()}let ${bodyVarName}: ${inClosure ? 'Result<' : ''}${helpers.getTypeDeclaration(requestContentType)}${inClosure ? '>' : ''} = ${requestContentType.content.name} {\n`;
  indent.push();
  for (const partialBodyParam of paramGroups.partialBody) {
    if (partialBodyParam.type.content !== requestContentType.content) {
      throw new CodegenError('InternalError', `spread param ${partialBodyParam.name} has conflicting model type ${partialBodyParam.type.content.name}, expected model type ${requestContentType.content.name}`);
    }

    if (partialBodyParam.optional) {
      body += `${indent.get()}${partialBodyParam.name}: options.${partialBodyParam.name}${inClosure ? '.clone()' : ''},\n`;
      continue;
    }

    let initializer = partialBodyParam.name;
    if (inClosure) {
      initializer += '.clone()';
    }
    if (requestContentType.content.visibility === 'pub') {
      initializer = `Some(${initializer})`;
    }

    if (initializer !== partialBodyParam.name) {
      initializer = `${partialBodyParam.name}: ${initializer}`;
    }

    body += `${indent.get()}${initializer},\n`;
  }

  body += `${indent.pop().get()}}.try_into()`;
  if (inClosure) {
    body += `;\n`;
  } else {
    body += `?;\n`;
  }
  return body;
}

/**
 * emits the code for building the HTTP request.
 * assumes that there's a local var 'url' which is the Url.
 * creates a mutable local 'request' which is the Request instance.
 * 
 * @param indent the indentation helper currently in scope
 * @param use the use statement builder currently in scope
 * @param method the method for which we're building the body
 * @param paramGroups the param groups for the provided method
 * @param inClosure indicates if the request is being constructed within a closure (e.g. pageable methods)
 * @param urlVarName the name of var that contains the URL
 * @param cloneUrl indicates if url should be cloned when it is passed to initialize request
 * @param forceMut indicates whether request should get declared as 'mut' regardless of whether there are any headers to set
 * @returns the request construction code
 */
function constructRequest(indent: helpers.indentation, use: Use, method: ClientMethod, paramGroups: MethodParamGroups, inClosure: boolean, urlVarName: string, cloneUrl: boolean = false, forceMut: boolean = true): { requestVarName: string, content: string } {
  // when constructing the request var name we need to ensure
  // that it doesn't collide with any parameter name.
  const requestVarName = helpers.getUniqueVarName(method.params, ['request', 'core_req']);
  let body = `${indent.get()}let ${(forceMut || paramGroups.header.length > 0) ? 'mut ' : ''}${requestVarName} = Request::new(${urlVarName}${cloneUrl ? '.clone()' : ''}, Method::${utils.capitalize(method.httpMethod)});\n`;

  body += applyHeaderParams(indent, use, method, paramGroups, inClosure, requestVarName);

  const optionalContentTypeParam = getOptionalContentTypeParam(paramGroups);

  const bodyParam = paramGroups.body;
  if (bodyParam) {
    body += getParamValueHelper(indent, bodyParam, () => {
      let bodyParamContent = '';
      if (optionalContentTypeParam) {
        bodyParamContent = `${indent.get()}${requestVarName}.insert_header("${optionalContentTypeParam.header.toLowerCase()}", ${getHeaderPathQueryParamValue(use, optionalContentTypeParam, !inClosure, false)});\n`;
      }
      bodyParamContent += `${indent.get()}${requestVarName}.set_body(${bodyParam.name}${inClosure ? '.clone()' : ''});\n`;
      return bodyParamContent;
    });
  } else if (paramGroups.partialBody.length > 0) {
    if (inClosure) {
      throw new CodegenError('InternalError', 'partial body request construction in closures must use a dedicated fallible path');
    }
    body += constructPartialBodyRequestContent(indent, use, paramGroups, inClosure, 'body');
    body += `${indent.get()}${requestVarName}.set_body(body);\n`;
  }

  return {
    requestVarName: requestVarName,
    content: body
  };
}

function constructFallibleInitialPollerRequest(indent: helpers.indentation, use: Use, method: ClientMethod, paramGroups: MethodParamGroups, requestVarName: string): string {
  if (paramGroups.partialBody.length === 0) {
    throw new CodegenError('InternalError', 'expected partial body params for fallible poller request construction');
  }

  const optionalContentTypeParam = getOptionalContentTypeParam(paramGroups);

  let body = constructPartialBodyRequestContent(indent, use, paramGroups, true, 'result');
  body += `${indent.get()}match result {\n`;
  body += `${indent.push().get()}Ok(body) => {\n`;
  body += `${indent.push().get()}let mut ${requestVarName} = Request::new(url.clone(), Method::${utils.capitalize(method.httpMethod)});\n`;
  body += applyHeaderParams(indent, use, method, paramGroups, true, requestVarName);
  if (optionalContentTypeParam) {
    body += `${indent.get()}${requestVarName}.insert_header("${optionalContentTypeParam.header.toLowerCase()}", ${getHeaderPathQueryParamValue(use, optionalContentTypeParam, false, false)});\n`;
  }
  body += `${indent.get()}${requestVarName}.set_body(body);\n`;
  body += `${indent.get()}Ok((${requestVarName}, PollerContinuation::Links { next_link: url.clone(), final_link: None, }))\n`;
  body += `${indent.pop().get()}}\n`;
  body += `${indent.get()}Err(e) => Err(e),\n`;
  body += `${indent.pop().get()}}\n`;
  return body;
}


/**
 * Returns 'mut ' if the Url local var needs to be mutable, else the empty string.
 * @param paramGroups the param groups associated with the Url being constructed.
 * @param method the method associated with the Url being constructed.
 * @returns 'mut ' or the empty string
 */
function urlVarNeedsMut(paramGroups: MethodParamGroups, method: ClientMethod): string {
  if (paramGroups.path.length > 0 || paramGroups.query.length > 0 || method.httpPath !== '/') {
    return 'mut ';
  }
  return '';
}

/**
 * emits "if path_param is empty then error" checks for string method path parameters
 * 
 * @param indent the indentation helper currently in scope
 * @param params the path params to enumerate, can be empty
 * @returns the empty path param checks or the empty string if there are no checks
 */
function checkEmptyRequiredPathParams(indent: helpers.indentation, params: Array<PathParamType>): string {
  let checks = '';
  for (const param of params) {
    if (param.optional || param.location === 'client' || param.minLength === 0) {
      continue;
    }
    checks += emitEmptyPathParamCheck(indent, param);
  }
  return checks;
}

/**
 * emits the "if path_param is empty then error" check.
 * this is only applicable when the path param's type can
 * be empty (e.g. a string). for types that can't be empty
 * the empty string is returned.
 * 
 * @param indent the indentation helper currently in scope
 * @param param the path param for which to emit the check
 * @returns the check or the empty string
 */
function emitEmptyPathParamCheck(indent: helpers.indentation, param: PathParamType): string {
  let toString = '';
  const paramType = param.type.kind === 'ref' ? param.type.type : param.type;
  switch (paramType.kind) {
    case 'String':
    case 'str':
      // need to check these for zero length
      break;
    case 'enum':
      if (!paramType.extensible) {
        // fixed enums will always have a value
        return '';
      }
      // need to get the underlying string value
      toString = '.as_ref()';
      break;
    default:
      // no length to check so bail
      return '';
  }
  const paramRef = qualifiedParamName(param);
  return helpers.buildIfBlock(indent, {
    condition: `${paramRef}${toString}.is_empty()`,
    body: (indent) => `${indent.get()}return Err(azure_core::Error::with_message(azure_core::error::ErrorKind::Other, "parameter ${param.name} cannot be empty"));\n`,
  });
}

/**
 * constructs the body for an async client method
 * 
 * @param indent the indentation helper currently in scope
 * @param use the use statement builder currently in scope
 * @param client the client to which the method belongs
 * @param method the method for the body to build
 * @returns the contents of the method body
 */
function getAsyncMethodBody(indent: helpers.indentation, use: Use, client: rust.Client, method: rust.AsyncMethod): string {
  use.add('azure_core::http', 'Method', 'Request');

  const urlVarName = helpers.getUniqueVarName(method.params, ['url', 'url_var']);
  const paramGroups = getMethodParamGroup(method);
  let body = checkEmptyRequiredPathParams(indent, paramGroups.path);
  body += 'let options = options.unwrap_or_default();\n';
  body += emitFakeCapture(client, method);
  body += `${indent.get()}let ctx = options.method_options.context.to_borrowed();\n`;
  body += `${indent.get()}let ${urlVarNeedsMut(paramGroups, method)}${urlVarName} = self.${client.endpoint.name}.clone();\n`;

  body += constructUrl(indent, use, method, paramGroups, urlVarName);
  const requestResult = constructRequest(indent, use, method, paramGroups, false, urlVarName);
  body += requestResult.content;

  let pipelineMethod: string;
  switch (method.returns.type.kind) {
    case 'asyncResponse':
      pipelineMethod = 'stream';
      break;
    case 'response':
      pipelineMethod = 'send';
      break;
    case 'responseUnion':
      pipelineMethod = method.returns.type.variants.some(variant => variant.response.kind === 'asyncResponse') ? 'stream' : 'send';
      break;
  }
  body += `${indent.get()}let rsp = self.pipeline.${pipelineMethod}(&ctx, &mut ${requestResult.requestVarName}, ${getPipelineOptions(indent, use, method)}).await?;\n`;
  if (method.returns.type.kind === 'responseUnion') {
    body += `${indent.get()}Ok(match u16::from(rsp.status()) {\n`;
    indent.push();
    for (const variant of method.returns.type.variants) {
      body += `${indent.get()}${variant.statusCodes.join(' | ')} => ${method.returns.type.name}::${variant.name}(rsp.into()),\n`;
    }
    body += `${indent.get()}_ => unreachable!("pipeline accepted a success status not described by the operation"),\n`;
    body += `${indent.pop().get()}})\n`;
  } else {
    body += `${indent.get()}Ok(rsp.into())\n`;
  }
  return body;
}

/** describes a field emitted in a local helper struct. */
interface HelperStructField {
  name: string;
  serdeName?: string;
  type: string;
  attributes?: Array<string>;
}

/** describes a local helper struct emitted inside a generated method. */
interface HelperStructDefinition {
  name: string;
  fields: Array<HelperStructField>;
}

/**
 * returns the generated helper type name for a pageable or LRO method.
 *
 * @param client the client that owns the method
 * @param method the method that owns the helper type
 * @param suffix the helper type suffix
 * @returns the generated helper type name
 */
function getMethodHelperTypeName(client: rust.Client, method: rust.PageableMethod | rust.LroMethod, suffix: 'Page' | 'Monitor'): string {
  return `${client.name}${utils.pascalCase(method.name, false)}${suffix}`;
}

/**
 * emits a local helper struct used for minimal response deserialization.
 *
 * @param indent the indentation helper currently in scope
 * @param helperStruct the helper struct to emit
 * @returns the helper struct source
 */
function emitHelperStruct(indent: helpers.indentation, helperStruct: HelperStructDefinition): string {
  let body = `${indent.get()}#[derive(serde::Deserialize)]\n`;
  body += `${indent.get()}struct ${helperStruct.name} {\n`;
  indent.push();
  for (const field of helperStruct.fields) {
    const attributes = field.attributes ?? (field.serdeName !== undefined && field.serdeName !== field.name
      ? [`rename = ${JSON.stringify(field.serdeName)}`] : []);
    if (attributes.length > 0) {
      body += `${indent.get()}#[serde(${attributes.join(', ')})]\n`;
    }
    body += `${indent.get()}${field.name}: ${field.type},\n`;
  }
  body += `${indent.pop().get()}}\n`;
  return body;
}

/**
 * returns the helper struct(s) needed to deserialize only pageable continuation fields.
 *
 * @param indent the indentation helper currently in scope
 * @param client the client that owns the method
 * @param method the pageable method to inspect
 * @returns the helper struct source and root type name, or undefined if not needed
 */
function getPageableResponseHelperStruct(indent: helpers.indentation, client: rust.Client, method: rust.PageableMethod): { content: string; typeName: string } | undefined {
  let nextLinkPath: Array<rust.ModelField> | undefined;
  if (method.strategy?.kind === 'nextLink') {
    nextLinkPath = method.strategy.nextLinkPath;
  } else if (method.strategy?.kind === 'continuationToken' && method.strategy.responseToken.kind === 'nextLink') {
    nextLinkPath = method.strategy.responseToken.nextLinkPath;
  }

  if (!nextLinkPath) {
    return undefined;
  }

  const typeName = getMethodHelperTypeName(client, method, 'Page');
  const helperStructNames = nextLinkPath.map((_, i) => i === 0 ? typeName : `${typeName}${i + 1}`);
  const helperStructs = new Array<HelperStructDefinition>();

  for (let i = nextLinkPath.length - 1; i >= 0; --i) {
    const field = nextLinkPath[i];
    helperStructs.unshift({
      name: helperStructNames[i],
      fields: [{
        name: field.name,
        serdeName: field.serde,
        type: i === nextLinkPath.length - 1 ? 'Option<String>' : `Option<${helperStructNames[i + 1]}>`,
      }],
    });
  }

  let content = '';
  for (const helperStruct of helperStructs) {
    content += emitHelperStruct(indent, helperStruct);
    content += '\n';
  }

  return {
    content,
    typeName,
  };
}

/** Projects the selected status path only when the response has unrelated fields. */
function getLroMonitorHelperStruct(indent: helpers.indentation, use: Use, source: rust.LroMonitorSource, typeName: string): { content: string; typeName: string; names: string[] } {
  const customizedParent = source.path.findIndex((field, index) =>
    index < source.path.length - 1 && (field.customizations.some(custom => custom.kind === 'deserializeWith')
      || (field.flags & rust.ModelFieldFlags.DeserializeEmptyStringAsNone) !== 0));
  // A custom deserializer returns the original field type, not a projected envelope.
  const path = customizedParent < 0 ? source.path : source.path.slice(0, customizedParent + 1);
  let model = source.model;
  let needsHelper = false;
  for (const field of path) {
    needsHelper ||= model.fields.length !== 1;
    const nested = helpers.unwrapType(field.type);
    if (nested.kind === 'model') {
      model = nested;
    }
  }
  if (!needsHelper) {
    use.addForType(source.model);
    return { content: '', typeName: helpers.getTypeDeclaration(source.model), names: [] };
  }
  let content = `${indent.get()}// Reads operation status without decoding unrelated response fields.\n`;
  const names = path.map((_, index) => typeName + path.slice(0, index).map(field => utils.pascalCase(field.name, false)).join(''));
  for (let i = 0; i < path.length; ++i) {
    const field = path[i];
    if (i === path.length - 1) {
      use.addForType(field.type);
    }
    const rename = getSerDeRename(field);
    const deserialize = getFieldDeserializer(field, use);
    const type = i === path.length - 1 ? helpers.getTypeDeclaration(field.type)
      : field.type.kind === 'option' ? `Option<${names[i + 1]}>` : names[i + 1];
    content += emitHelperStruct(indent, {
      name: names[i],
      fields: [{
        name: field.name,
        type,
        attributes: [
          ...(rename === undefined ? [] : [`rename = ${JSON.stringify(rename)}`]),
          ...(deserialize === undefined ? [] : [`deserialize_with = "${deserialize}"`]),
        ],
      }],
    });
  }
  return { content, typeName, names };
}

/**
 * constructs the body for a pageable client method
 * 
 * @param indent the indentation helper currently in scope
 * @param use the use statement builder currently in scope
 * @param client the client to which the method belongs
 * @param method the method for the body to build
 * @returns the contents of the method body
 */
function getPageableMethodBody(indent: helpers.indentation, use: Use, client: rust.Client, method: rust.PageableMethod): string {
  const returnType = method.returns.type;
  const responseUnion = (returnType.kind === 'pager' || returnType.kind === 'pageIterator')
    && returnType.type.kind === 'responseUnion' ? returnType.type : undefined;
  const iteratorTypeName = responseUnion && returnType.kind === 'pager' ? 'ItemIterator' : returnType.name;
  const bodyVariant = responseUnion?.variants.find(variant => variant.hasBody);
  if (responseUnion && responseUnion.variants.filter(variant => variant.hasBody).length !== 1) {
    throw new CodegenError('UnsupportedTsp', `pageable method ${method.name} must have exactly one body response shape`);
  }

  use.add('azure_core::http', 'Method', 'Request', 'Url');
  use.add('azure_core::http::pager', 'PagerResult', 'PagerState');
  use.add('azure_core', 'Result');
  use.addForType(method.returns.type);
  use.addForType(helpers.unwrapType(method.returns.type));

  const paramGroups = getMethodParamGroup(method);
  const nextLinkMethod = method.strategy?.kind === 'nextLink' ? method.strategy.httpMethod : method.httpMethod;
  const separateNextLinkRequest = nextLinkMethod !== method.httpMethod;
  const nextLinkFields = method.strategy?.kind === 'nextLink' ? method.strategy.nextLinkPath : [];
  const initialPageVar = helpers.getUniqueVarName([...method.params, ...methodParameters(method), ...nextLinkFields], ['is_initial']);
  const urlVar = method.strategy ? 'first_url' : helpers.getUniqueVarName(method.params, ['url', 'url_var']);
  const pageableResponseHelperStruct = getPageableResponseHelperStruct(indent, client, method);

  let body = checkEmptyRequiredPathParams(indent, paramGroups.path);
  body += 'let options = options.unwrap_or_default().into_owned();\n';
  body += emitFakeCapture(client, method);
  body += `${indent.get()}let pipeline = self.pipeline.clone();\n`;
  body += `${indent.get()}let ${urlVarNeedsMut(paramGroups, method)}${urlVar} = self.${client.endpoint.name}.clone();\n`;
  body += constructUrl(indent, use, method, paramGroups, urlVar);
  if (pageableResponseHelperStruct) {
    body += pageableResponseHelperStruct.content;
  }

  // passed to constructRequest. we only need to
  // clone it for the non-continuation case.
  let cloneUrl = false;

  // this will be either the inner URL var created
  // during paging or the initial URL var when there's
  // no paging strategy
  let srcUrlVar: string;

  if (method.strategy) {
    if (paramGroups.apiVersion) {
      body += `${indent.get()}let ${paramGroups.apiVersion.name} = ${getHeaderPathQueryParamValue(use, paramGroups.apiVersion, true, true)}.clone();\n`;
    }

    switch (method.strategy.kind) {
      case 'continuationToken': {
        const reqTokenParam = method.strategy.requestToken.name;
        body += `${indent.get()}Ok(${iteratorTypeName}::new(move |${reqTokenParam}: PagerState, pager_options| {\n`;
        body += `${indent.push().get()}let ${method.strategy.requestToken.kind === 'queryScalar' ? 'mut ' : ''}url = first_url.clone();\n`;
        if (method.strategy.requestToken.kind === 'queryScalar') {
          // if the url already contains the token query param,
          // e.g. we started on some page, then we need to remove
          // it before appending the token for the next page.
          use.add('azure_core::http', 'UrlExt');
          const reqTokenValue = method.strategy.requestToken.key;
          body += `${indent.get()}${helpers.buildIfBlock(indent, {
            condition: `let PagerState::More(${reqTokenParam}) = ${reqTokenParam}`,
            body: (indent) => {
              return `${indent.get()}let mut query_builder = url.query_builder();\n`
                + `${indent.get()}query_builder.set_pair("${reqTokenValue}", ${reqTokenParam}.as_ref());\n`
                + `${indent.get()}query_builder.build();\n`;
            }
          })}\n`;
        }
        srcUrlVar = 'url';
        break;
      }
      case 'nextLink': {
        const nextLinkName = method.strategy.nextLinkPath[method.strategy.nextLinkPath.length - 1].name;
        const reinjectedParams = method.strategy.reinjectedParams;
        body += `${indent.get()}Ok(${iteratorTypeName}::new(move |${nextLinkName}: PagerState, pager_options| {\n`;
        indent.push();
        if (separateNextLinkRequest) {
          body += `${indent.get()}let ${initialPageVar} = matches!(&${nextLinkName}, PagerState::Initial);\n`;
        }
        body += `${indent.get()}let url = ` + helpers.buildMatch(indent, nextLinkName, [{
          pattern: `PagerState::More(${nextLinkName})`,
          body: (indent) => {
            const cloneNextLink = `${indent.get()}let mut ${nextLinkName}: Url = ${nextLinkName}.try_into().expect("expected Url");\n`;
            let content = '';
            let hasQueryBuilder = false;
            let needsTryInto = true;
            if (paramGroups.apiVersion && paramGroups.apiVersion.kind === 'queryScalar') {
              content += cloneNextLink;
              hasQueryBuilder = true;
              needsTryInto = false;
              use.add('azure_core::http', 'UrlExt');
              content += `${indent.get()}let mut query_builder = ${nextLinkName}.query_builder();\n`;
              content += `${indent.get()}query_builder.set_pair("${paramGroups.apiVersion.key}", &${paramGroups.apiVersion.name});\n`;
            } else if (reinjectedParams.length > 0) {
              // if we didn't try_into above, we'll need to do it for this case
              needsTryInto = false;
              content += cloneNextLink;
            }

            // add query params for reinjection
            if (reinjectedParams.length > 0 && !hasQueryBuilder) {
              hasQueryBuilder = true;
              use.add('azure_core::http', 'UrlExt');
              content += `${indent.get()}let mut query_builder = ${nextLinkName}.query_builder();\n`;
            }
            for (const reinjectedParam of reinjectedParams) {
              content += getParamValueHelper(indent, reinjectedParam, () => {
                return `${indent.get()}query_builder.set_pair("${reinjectedParam.key}", ${getHeaderPathQueryParamValue(use, reinjectedParam, false, false)});\n`;
              });
            }
            if (hasQueryBuilder) {
              content += `${indent.get()}query_builder.build();\n`;
            }
            content += `${indent.get()}${nextLinkName}${needsTryInto ? '.try_into().expect("expected Url")' : ''}\n`;
            return content;
          }
        }, {
          pattern: 'PagerState::Initial',
          body: (indent) => `${indent.get()}${urlVar}.clone()\n`
        }]);
        body += ';\n';
        srcUrlVar = 'url';
        break;
      }
    }
  } else {
    // no next link when there's no strategy
    body += `${indent.get()}Ok(${iteratorTypeName}::new(move |_: PagerState, pager_options| {\n`;
    indent.push();
    cloneUrl = true;
    srcUrlVar = urlVar;
  }

  // Pipeline::send() returns a RawResponse, so no reason to declare the type if not something else.
  let rspType = '';
  let rspInto = '';
  if (!responseUnion && method.strategy && method.strategy.kind === 'continuationToken' && method.strategy.responseToken.kind === 'responseHeaderScalar') {
    // the continuation token comes from a response header. therefore,
    // we need a Response<T> so we have access to the header trait.
    use.addForType(method.returns.type.type);
    const rspTypeDecl = helpers.getTypeDeclaration(method.returns.type.type);
    rspType = `: ${rspTypeDecl}`;
    rspInto = '.into()';
  }

  let requestResult: ReturnType<typeof constructRequest>;
  if (separateNextLinkRequest) {
    body += `${indent.get()}let mut ${helpers.getUniqueVarName(method.params, ['request', 'core_req'])} = if ${initialPageVar} {\n`;
    requestResult = constructRequest(indent.push(), use, method, paramGroups, true, srcUrlVar, cloneUrl);
    body += requestResult.content + `${indent.get()}${requestResult.requestVarName}\n`;
    body += `${indent.pop().get()}} else {\n`;
    const nextParamGroups = nextLinkMethod === 'get' ? {
      ...paramGroups,
      body: undefined,
      partialBody: [],
      header: paramGroups.header.filter(param => param.header.toLowerCase() !== 'content-type'),
    } : paramGroups;
    const nextRequest = constructRequest(indent.push(), use, { ...method, httpMethod: nextLinkMethod }, nextParamGroups, true, srcUrlVar, cloneUrl);
    body += nextRequest.content + `${indent.get()}${nextRequest.requestVarName}\n`;
    body += `${indent.pop().get()}};\n`;
  } else {
    requestResult = constructRequest(indent, use, method, paramGroups, true, srcUrlVar, cloneUrl);
    body += requestResult.content;
  }
  body += `${indent.get()}let pipeline = pipeline.clone();\n`;
  body += `${indent.get()}Box::pin(`;
  if (method.strategy?.kind === 'nextLink') {
    body += `{\n${indent.push().get()}let first_url = first_url.clone();\n${indent.get()}`;
  }
  body += `async move {\n`;
  body += `${indent.push().get()}let rsp${rspType} = pipeline.send(&pager_options.context, &mut ${requestResult.requestVarName}, ${getPipelineOptions(indent, use, method)}).await?${rspInto};\n`;

  if (responseUnion) {
    use.add('azure_core::http', 'RawResponse');
    for (const variant of responseUnion.variants.filter(variant => !variant.hasBody)) {
      body += `${indent.get()}if [${variant.statusCodes.join(', ')}].contains(&u16::from(rsp.status())) {\n`;
      body += `${indent.push().get()}return Ok(PagerResult::Done { response: ${responseUnion.name}::${variant.name}(rsp.into()) });\n`;
      body += `${indent.pop().get()}}\n`;
    }
  }

  // check if we need to extract the next link field from the response model
  if (method.strategy && (method.strategy.kind === 'nextLink' || method.strategy.responseToken.kind === 'nextLink')) {
    const bodyFormat = getPageableBodyFormat(method);
    use.add('azure_core', bodyFormat, 'http::RawResponse');
    body += `${indent.get()}let (status, headers, body) = rsp.deconstruct();\n`;
    const deserialize = `${bodyFormat}::from_${bodyFormat}`;
    body += `${indent.get()}let res: ${pageableResponseHelperStruct?.typeName ?? helpers.getTypeDeclaration(helpers.unwrapType(method.returns.type))} = ${deserialize}(&body)?;\n`;
    const bodyResponseType = responseUnion && bodyVariant ? `: ${helpers.getTypeDeclaration(bodyVariant.response)}` : '';
    if (responseUnion && bodyVariant) {
      use.addForType(bodyVariant.response);
    }
    body += `${indent.get()}let rsp${bodyResponseType} = RawResponse::from_bytes(status, headers, body).into();\n`;
  }

  if (responseUnion && bodyVariant) {
    body += `${indent.get()}let rsp = ${responseUnion.name}::${bodyVariant.name}(rsp);\n`;
  }

  if (method.strategy) {
    /** provides access to the next link field, handling nested fields as required */
    const buildNextLinkPath = function (nextLinkPath: Array<rust.ModelField>): string {
      let fullPath = nextLinkPath[0].name;
      if (nextLinkPath.length > 1) {
        for (let i = 1; i < nextLinkPath.length; ++i) {
          const prev = nextLinkPath[i - 1];
          const cur = nextLinkPath[i];
          fullPath += `.and_then(|${prev.name}| ${prev.name}.${cur.name})`;
        }
      }
      return fullPath;
    };

    use.add('azure_core::http::pager', 'PagerContinuation');

    let srcNextPage: string;
    let nextPageValue: string;
    let continuation: string;
    switch (method.strategy.kind) {
      case 'continuationToken':
        switch (method.strategy.responseToken.kind) {
          case 'nextLink':
            nextPageValue = method.strategy.responseToken.nextLinkPath[method.strategy.responseToken.nextLinkPath.length - 1].name;
            srcNextPage = `res.${buildNextLinkPath(method.strategy.responseToken.nextLinkPath)}`;
            break;
          case 'responseHeaderScalar':
            if (!method.responseHeaders) {
              throw new CodegenError('InternalError', `missing response headers trait for method ${method.name}`);
            }
            nextPageValue = method.strategy.responseToken.name;
            use.addForType(method.responseHeaders);
            srcNextPage = `rsp.${method.strategy.responseToken.name}()?`;
            break;
        }
        continuation = `PagerContinuation::Token(${nextPageValue})`;
        break;
      case 'nextLink': {
        const lastFieldName = method.strategy.nextLinkPath[method.strategy.nextLinkPath.length - 1].name;
        nextPageValue = lastFieldName;
        srcNextPage = `res.${buildNextLinkPath(method.strategy.nextLinkPath)}`;
        continuation = `PagerContinuation::Link(first_url.join(${lastFieldName}.as_ref())?)`;
        break;
      }
    }

    // we need to handle the case where the next page value is the empty string,
    // so checking strictly for None(theNextLink) is insufficient.
    // the most common case for this is XML, e.g. an empty tag like <NextLink />
    body += `${indent.get()}Ok(${helpers.buildMatch(indent, srcNextPage, [{
      pattern: `Some(${nextPageValue}) if !${nextPageValue}.is_empty()`,
      body: (indent) => {
        return `${indent.get()}response: rsp, continuation: ${continuation}\n`;
      },
      returns: 'PagerResult::More',
    }, {
      pattern: '_',
      body: (indent) => {
        return `${indent.get()}response: rsp\n`;
      },
      returns: 'PagerResult::Done',
    }])}`;
    body += ')\n'; // end Ok
  } else {
    // non-continuation case, so we don't need to worry about next links, continuation tokens, etc...
    body += `${indent.get()}Ok(PagerResult::Done { response: ${responseUnion ? 'rsp' : 'rsp.into()'} })\n`;
  }

  if (method.strategy?.kind === 'nextLink') {
    body += `${indent.pop().get()}}\n`;
  }
  body += `${indent.pop().get()}})\n`; // end Box::pin(async move {
  body += `${indent.get()}},\n${indent.get()}Some(options.method_options),\n`; // end move {
  body += `${indent.pop().get()}))`; // end Ok(Pager::new(

  return body;
}

function getPageableBodyFormat(method: rust.PageableMethod): helpers.ModelFormat {
  const responseType = method.returns.type;
  if (responseType.kind !== 'pager' && responseType.kind !== 'pageIterator') {
    throw new CodegenError('InternalError', `pageable method ${method.name} has an unexpected return type`);
  }
  const response = responseType.type;
  if (response.kind === 'responseUnion') {
    const bodyResponse = response.variants.find(variant =>
      variant.response.kind === 'response' && variant.response.format !== 'NoFormat');
    if (!bodyResponse || bodyResponse.response.kind !== 'response') {
      throw new CodegenError('InternalError', `pageable method ${method.name} has no modeled body response`);
    }
    if (bodyResponse.response.format !== 'JsonFormat' && bodyResponse.response.format !== 'XmlFormat') {
      throw new CodegenError('InternalError', `pageable method ${method.name} has an unsupported body format`);
    }
    return helpers.convertResponseFormat(bodyResponse.response.format);
  }
  return helpers.convertResponseFormat(response.format);
}

/**
 * constructs the body for an LRO client method
 *
 * @param crate the crate to which method belongs
 * @param indent the indentation helper currently in scope
 * @param use the use statement builder currently in scope
 * @param client the client to which the method belongs
 * @param method the method for the body to build
 * @returns the contents of the method body
 */
function getResourceManagerLroMethodBody(crate: rust.Crate, indent: helpers.indentation, use: Use, client: rust.Client, method: rust.LroMethod): string {
  use.add('azure_core::http', 'Method', 'Request');
  use.addForType(helpers.unwrapType(method.returns.type));
  use.add('azure_core::http::poller::resource_manager', 'new_poller');
  const params = getMethodParamGroup(method);
  const url = helpers.getUniqueVarName(method.params, ['url', 'url_var']);
  let body = 'let options = options.unwrap_or_default().into_owned();\n';
  body += emitFakeCapture(client, method);
  body += `${indent.get()}let ${urlVarNeedsMut(params, method)}${url} = self.${client.endpoint.name}.clone();\n`;
  body += constructUrl(indent, use, method, params, url);
  const request = constructRequest(indent, use, method, params, false, url, false,
    params.body !== undefined || params.partialBody.length > 0);
  body += request.content;

  let finalState = 'None';
  const selection = method.resourceManagerFinalState;
  if (selection) {
    use.add('azure_core::http::poller::resource_manager', 'FinalStateVia');
    let callback = '';
    if (selection.selector === 'OperationLocation') {
      const path = selection.resultPath;
      callback = '( |response| {\n';
      if (path.length > 0) {
        crate.addDependency(new rust.CrateDependency('serde_json', ['raw_value']));
        use.add('azure_core', 'Bytes');
        use.add('azure_core::http', 'RawResponse');
        indent.push();
        for (let i = 0; i < path.length; ++i) {
          callback += `${indent.get()}#[derive(serde::Deserialize)]\n`;
          callback += `${indent.get()}struct ResultEnvelope${i}<'a> {\n`;
          callback += `${indent.push().get()}#[serde(borrow, rename = ${JSON.stringify(path[i])})]\n`;
          callback += `${indent.get()}value: ${i === path.length - 1 ? "&'a serde_json::value::RawValue" : `ResultEnvelope${i + 1}<'a>`},\n`;
          callback += `${indent.pop().get()}}\n`;
        }
        callback += `${indent.get()}let (status, headers, body) = response.deconstruct();\n`;
        callback += `${indent.get()}let bytes = Bytes::from(body);\n`;
        callback += `${indent.get()}let envelope: ResultEnvelope0<'_> = serde_json::from_slice(&bytes)?;\n`;
        callback += `${indent.get()}let result = bytes.slice_ref(envelope${'.value'.repeat(path.length)}.get().as_bytes());\n`;
        callback += `${indent.get()}Ok(RawResponse::from_bytes(status, headers, result).into())\n`;
        indent.pop();
      } else {
        callback += `${indent.get()}Ok(response.to_raw_response().into())\n`;
      }
      callback += `${indent.get()}})`;
    }
    finalState = `Some(FinalStateVia::${selection.selector}${callback})`;
  }
  body += `${indent.get()}Ok(new_poller(self.pipeline.clone(), ${request.requestVarName}, ${finalState}, Some(options.method_options)))\n`;
  return body;
}

function getLroMethodBody(crate: rust.Crate, indent: helpers.indentation, use: Use, client: rust.Client, method: rust.LroMethod): string {
  if (crate.type === 'azure-arm') {
    return getResourceManagerLroMethodBody(crate, indent, use, client, method);
  }
  let pollingStepHeaderName = method.polling?.link?.kind === 'header' ? method.polling.link.name : undefined;
  if (!method.polling) {
    for (const header of ['operation-location', 'azure-asyncoperation', 'location']) {
      if (method.responseHeaders?.headers.some(h => h.header.toLowerCase() === header)) {
        pollingStepHeaderName = header;
        break;
      }
    }
  }

  const bodyFormat = helpers.convertResponseFormat(method.returns.type.type.format);
  const initial = method.polling?.initial;
  const needsInitial = initial !== undefined || method.polling?.link?.kind === 'body';
  const pollingLinkName = method.polling?.link?.kind === 'body' ? method.polling.link.field.serde : pollingStepHeaderName;
  const inlineResult = method.finalResultStrategy.kind === 'header' && method.finalResultStrategy.headerName === pollingLinkName;

  use.add('azure_core::http', 'Method', 'RawResponse', 'Request', 'Url');
  use.add('azure_core::http::headers', 'RETRY_AFTER', 'X_MS_RETRY_AFTER_MS', 'RETRY_AFTER_MS');
  use.add('azure_core::http::poller', 'get_retry_after', 'PollerContinuation', 'PollerResult', 'PollerState', 'PollerStatus');
  if (!method.polling) {
    use.add('azure_core::http::poller', 'StatusMonitor');
  }
  if (pollingStepHeaderName !== undefined || (method.finalResultStrategy.kind !== 'originalUri' && !inlineResult)) {
    use.add('azure_core::http::headers', 'HeaderName');
  }

  use.addForType(method.returns.type);
  use.addForType(helpers.unwrapType(method.returns.type));

  const paramGroups = getMethodParamGroup(method);
  const urlVar = helpers.getUniqueVarName(method.params, ['url', 'url_var']);

  const initialVar = needsInitial ? helpers.getUniqueVarName(method.params, ['is_initial', 'is_initial_response']) : '';
  const statusVar = helpers.getUniqueVarName(method.params, ['poller_status', 'operation_status']);
  const responseVar = helpers.getUniqueVarName(method.params, ['res', 'monitor_response']);
  let body = 'let options = options.unwrap_or_default().into_owned();\n';
  const monitors = new Map<rust.LroMonitorSource, { typeName: string; content: string }>();
  const monitorNames: Array<{ name: string }> = [];
  const addMonitor = (source: rust.LroMonitorSource): void => {
    if (monitors.has(source)) {
      return;
    }
    const name = helpers.getUniqueVarName(monitorNames,
      [getMethodHelperTypeName(client, method, 'Monitor'), `${getMethodHelperTypeName(client, method, 'Monitor')}Initial`]);
    const helper = getLroMonitorHelperStruct(indent, use, source, name);
    monitorNames.push(...helper.names.map(name => ({ name })));
    monitors.set(source, helper);
    body += helper.content;
  };
  if (method.polling?.termination.kind === 'model-property') {
    addMonitor(method.polling.termination.source);
  }
  if (initial?.kind === 'monitor') {
    addMonitor(initial.source);
  } else if (initial?.kind === 'mixed') {
    for (const response of initial.responses) {
      if (response.source) {
        addMonitor(response.source);
      }
    }
  }
  body += emitFakeCapture(client, method);
  body += `${indent.get()}let pipeline = self.pipeline.clone();\n`;
  body += `${indent.get()}let ${urlVarNeedsMut(paramGroups, method)}${urlVar} = self.${client.endpoint.name}.clone();\n`;
  body += constructUrl(indent, use, method, paramGroups, urlVar);
  if (paramGroups.apiVersion) {
    body += `${indent.get()}let ${paramGroups.apiVersion.name} = ${getHeaderPathQueryParamValue(use, paramGroups.apiVersion, true, true)}.clone();\n`;
  }

  // we call this eagerly so that we have access to the request var name
  const initialRequestResult = paramGroups.partialBody.length > 0
    ? { requestVarName: helpers.getUniqueVarName(method.params, ['request', 'core_req']), content: '' }
    : constructRequest(indent, use, method, paramGroups, true, urlVar, true, false);

  const declareRequest = function (indent: helpers.indentation, use: Use, method: rust.LroMethod, paramGroups: MethodParamGroups, requestVarName: string, linkExpr: string, forceMut?: boolean, optionsPrefix?: string): string {
    let mutRequest = '';
    // if the only header is optional Content-Type it will not be used
    // by applyHeaderParams() in this case so don't make request mutable
    if (forceMut || paramGroups.header.length > 1 || (paramGroups.header.length === 1 && !isOptionalContentTypeHeader(paramGroups.header[0]))) {
      mutRequest = 'mut ';
    }

    return `${indent.get()}let ${mutRequest}${requestVarName} = Request::new(${linkExpr}, Method::Get);\n`
      + applyHeaderParams(indent, use, method, paramGroups, true, requestVarName, optionsPrefix);
  };

  body += `${indent.get()}Ok(${method.returns.type.name}::new(\n`
  body += `${indent.push().get()}move |poller_state: PollerState, poller_options| {\n`;
  if (needsInitial) {
    body += `${indent.get()}let ${initialVar} = matches!(&poller_state, PollerState::Initial);\n`;
  }
  const fallibleInitialPollerRequest = paramGroups.partialBody.length > 0
    ? constructFallibleInitialPollerRequest(indent, use, method, paramGroups, initialRequestResult.requestVarName)
    : undefined;
  body += `${indent.push().get()}let ${fallibleInitialPollerRequest ? 'poller_request: Result<(Request, PollerContinuation)>' : `(mut ${initialRequestResult.requestVarName}, continuation)`} = ${helpers.buildMatch(indent, 'poller_state', [{
    pattern: `PollerState::More(continuation)`,
    body: (indent) => {
      const mutNextLink = paramGroups.apiVersion?.kind === 'queryScalar' ? 'mut ' : '';
      const continuationMatchExpr = (!paramGroups.body && paramGroups.partialBody.length === 0) ? 'continuation.clone()' : 'continuation';
      let body = `${indent.get()}let (${mutNextLink}next_link, final_link) = ${helpers.buildMatch(indent, continuationMatchExpr, [{
        pattern: 'PollerContinuation::Links { next_link, final_link }',
        body: (indent) => `${indent.get()}(next_link, final_link)\n`,
      }, {
        pattern: '_',
        body: (indent) => `${indent.get()}unreachable!()\n`,
      }])};\n`;

      if (paramGroups.apiVersion?.kind === 'queryScalar') {
        use.add('azure_core::http', 'UrlExt');
        body += `${indent.get()}let mut query_builder = next_link.query_builder();\n`;
        body += `${indent.get()}query_builder.set_pair("${paramGroups.apiVersion.key}", &${paramGroups.apiVersion.name});\n`;
        body += `${indent.get()}query_builder.build();\n`;
      }

      body += declareRequest(indent, use, method, paramGroups, initialRequestResult.requestVarName, 'next_link.clone()');
      body += fallibleInitialPollerRequest
        ? `${indent.get()}Ok((${initialRequestResult.requestVarName}, PollerContinuation::Links { next_link, final_link }))\n`
        : `${indent.get()}(${initialRequestResult.requestVarName}, PollerContinuation::Links { next_link, final_link })\n`;
      return body;
    },
  }, {
    pattern: 'PollerState::Initial',
    body: (indent) => {
      let body = fallibleInitialPollerRequest ?? initialRequestResult.content;
      if (!fallibleInitialPollerRequest) {
        body += `${indent.get()}(${initialRequestResult.requestVarName}, PollerContinuation::Links { next_link: url.clone(), final_link: None, })\n`;
      }
      return body;
    },
  }])};\n`;
  body += `${indent.get()}let ctx = poller_options.context.clone();\n`
  body += `${indent.get()}let pipeline = pipeline.clone();\n`

  if (method.finalResultStrategy.kind === 'header' && !inlineResult) {
    // Avoid moving the poller closure's captured `url` into the async block.
    // We shadow it with a per-iteration clone so the outer closure can remain `Fn`.
    body += `${indent.get()}let url = url.clone();\n`
  }

  if (method.finalResultStrategy.kind === 'originalUri') {
    body += `${indent.get()}let final_link = url.clone();\n`

    for (const headerParam of paramGroups.header.filter(h => h.type.kind !== 'literal' && !isOptionalContentTypeHeader(h))) {
      if (headerParam.type.kind !== 'enum') {
        const optionsPrefix = headerParam.optional ? 'options.' : '';
        body += `${indent.get()}let ${headerParam.name} = ${optionsPrefix}${headerParam.name}.clone();\n`
      }
    }
  }

  body += `${indent.get()}Box::pin(async move {\n`
  if (fallibleInitialPollerRequest) {
    body += `${indent.push().get()}let (mut ${initialRequestResult.requestVarName}, continuation) = poller_request?;\n`;
    indent.pop();
  }
  body += `${indent.push().get()}let rsp = pipeline.send(&ctx, &mut ${initialRequestResult.requestVarName}, ${getPipelineOptions(indent, use, method)}).await?;\n`

  body += `${indent.get()}let (status, headers, body) = rsp.deconstruct();\n`

  const getContinuation = (statusExpression: string): string => {
    let body = '';
    const needsPoll = `!matches!(&${statusExpression}, PollerStatus::Succeeded | PollerStatus::Failed | PollerStatus::Canceled)`;
    if (pollingStepHeaderName !== undefined) {
      body += `${indent.get()}let continuation = ${helpers.buildIfBlock(indent, {
        condition: `let Some(operation_location) = headers.get_optional_string(&HeaderName::from_static("${pollingStepHeaderName}")).filter(|_| ${needsPoll})`,
        body: (indent) => {
          let body = `${indent.get()}let next_link = Url::parse(&operation_location)?;\n`;
          body += `${indent.get()}${helpers.buildMatch(indent, 'continuation', [{
            pattern: 'PollerContinuation::Links { final_link, .. }',
            body: (indent) => `${indent.get()}PollerContinuation::Links { next_link, final_link }\n`,
          }, {
            pattern: '_',
            body: (indent) => `${indent.get()}unreachable!()\n`,
          }])}\n`;
          return body;
        }
      }, {
        body: (indent) => `${indent.get()}continuation\n`
      })};\n`;
    }

    if (method.polling?.link?.kind === 'body') {
      const field = method.polling.link.field;
      const linkVar = helpers.getUniqueVarName(method.params, ['polling_link']);
      const linkType = `${getMethodHelperTypeName(client, method, 'Monitor')}Link`;
      body += `${indent.get()}let continuation = if ${initialVar} && ${needsPoll} {\n`;
      indent.push();
      body += emitHelperStruct(indent, { name: linkType, fields: [{
        name: field.name, serdeName: field.serde, type: helpers.getTypeDeclaration(field.type),
      }] });
      body += `${indent.get()}let ${linkVar}: ${linkType} = body.${bodyFormat}()?;\n`;
      const value = field.type.kind === 'option' ? `${linkVar}.${field.name}.ok_or_else(|| azure_core::Error::with_message(azure_core::error::ErrorKind::DataConversion, "missing polling link"))?` : `${linkVar}.${field.name}`;
      body += `${indent.get()}let next_link = Url::parse((${value}).as_ref())?;\n`;
      body += `${indent.get()}match continuation { PollerContinuation::Links { final_link, .. } => PollerContinuation::Links { next_link, final_link }, _ => unreachable!() }\n`;
      body += `${indent.pop().get()}} else { continuation };\n`;
    }

    return body;
  };

  const getFinalContinuation = (statusExpression: string): string => {
    let body = '';
    if (method.finalResultStrategy.kind === 'header' && !inlineResult) { // separate link for picking up the result
      body += `${indent.get()}let continuation = ${helpers.buildIfBlock(indent, {
        condition: `let Some(final_link) = headers.get_optional_string(&HeaderName::from_static("${method.finalResultStrategy.headerName}")).filter(|_| !matches!(&${statusExpression}, PollerStatus::Failed | PollerStatus::Canceled))`,
        body: (indent) => {
          let body = `${indent.get()}let final_link = Url::parse(&final_link)?;\n`;
          body += `${indent.get()}${helpers.buildMatch(indent, 'continuation', [{
            pattern: 'PollerContinuation::Links { next_link, .. }',
            body: (indent) => `${indent.get()}PollerContinuation::Links { next_link, final_link: Some(final_link) }\n`,
          }, {
            pattern: '_',
            body: (indent) => `${indent.get()}unreachable!()\n`,
          }])}\n`;
          return body;
        }
      }, {
        body: (indent) => `${indent.get()}continuation\n`
      })};\n`;
      body += `${indent.get()}let final_link = ${helpers.buildMatch(indent, '&continuation', [{
        pattern: 'PollerContinuation::Links { final_link, .. }',
        body: (indent) => `${indent.get()}final_link.clone().unwrap_or_else(|| url.clone())\n`,
      }, {
        pattern: '_',
        body: (indent) => `${indent.get()}unreachable!()\n`,
      }])};\n`;
    }
    return body;
  };

  body += `${indent.get()}let retry_after = get_retry_after(&headers, &[X_MS_RETRY_AFTER_MS, RETRY_AFTER_MS, RETRY_AFTER], &poller_options);\n`

  const deserialize = `${bodyFormat}::from_${bodyFormat}`;
  indent.push();
  const statusExpression = statusVar;
  if (method.polling) {
    const decodeStatus = (source: rust.LroMonitorSource): string => {
      use.add('azure_core::error', 'Error', 'ErrorKind');
      const helper = monitors.get(source)!;
      let content = `${indent.get()}let ${responseVar}: ${helper.typeName} = body.${bodyFormat}().map_err(|error| Error::with_error(ErrorKind::DataConversion, error, "invalid long-running operation status monitor"))?;\n`;
      let receiver = responseVar;
      for (let i = 0; i < source.path.length; ++i) {
        const field = source.path[i];
        const last = i === source.path.length - 1;
        if (last) {
          content += `${indent.get()}${helpers.getPollerStatusExpression(receiver, field, 'return Err(Error::with_message(ErrorKind::DataConversion, "long-running operation status monitor is missing an operation status"))')}\n`;
          continue;
        }
        if (field.type.kind === 'option') {
          content += `${indent.get()}let ${responseVar} = ${receiver}.${field.name}.as_ref().ok_or_else(|| Error::with_message(ErrorKind::DataConversion, "long-running operation status monitor is missing an operation status"))?;\n`;
          receiver = responseVar;
        } else {
          receiver += `.${field.name}`;
        }
      }
      return content;
    };
    const pollingHeader = pollingStepHeaderName
      ? ` || headers.get_optional_string(&HeaderName::from_static("${pollingStepHeaderName}")).is_some()`
      : '';
    const resourceStatus = (): string => method.polling?.link?.kind === 'body'
      || (method.httpMethod === 'post' && pollingStepHeaderName === 'azure-asyncoperation')
      ? `${indent.get()}PollerStatus::InProgress\n`
      : `${indent.get()}if status == azure_core::http::StatusCode::Accepted${pollingHeader} { PollerStatus::InProgress } else { PollerStatus::Succeeded }\n`;
    const pollingStatus = (): string => method.polling?.termination.kind === 'model-property'
      ? decodeStatus(method.polling.termination.source)
      : `${indent.get()}if status == azure_core::http::StatusCode::Accepted { PollerStatus::InProgress } else { PollerStatus::Succeeded }\n`;
    body += `${indent.get()}let ${statusVar} = {\n`;
    indent.push();
    if (initial) {
      body += `${indent.get()}if ${initialVar} {\n`;
      indent.push();
      if (initial.kind === 'resource') {
        body += resourceStatus();
      } else if (initial.kind === 'monitor') {
        body += decodeStatus(initial.source);
      } else {
        body += `${indent.get()}match u16::from(status) {\n`;
        indent.push();
        for (const response of initial.responses) {
          const selector = typeof response.status === 'number' ? `${response.status}` : `${response.status.start}..=${response.status.end}`;
          body += `${indent.get()}${selector} => {\n`;
          indent.push();
          body += response.source ? decodeStatus(response.source) : resourceStatus();
          body += `${indent.pop().get()}},\n`;
        }
        body += `${indent.get()}_ => unreachable!(),\n`;
        body += `${indent.pop().get()}}\n`;
      }
      body += `${indent.pop().get()}} else {\n`;
      indent.push();
      body += pollingStatus();
      body += `${indent.pop().get()}}\n`;
    } else {
      body += pollingStatus();
    }
    body += `${indent.pop().get()}};\n`;
  } else {
    use.add('azure_core', bodyFormat);
    body += `${indent.get()}let res: ${helpers.getTypeDeclaration(helpers.unwrapType(method.returns.type))} = ${deserialize}(&body)?;\n`;
    body += `${indent.get()}let ${statusVar} = res.status();\n`;
  }

  body += getContinuation(statusExpression);
  body += getFinalContinuation(statusExpression);

  if (method.finalResultStrategy.kind === 'header' && inlineResult) {
    body += `${indent.get()}let mut final_rsp: Option<RawResponse> = None;\n`
    body += `if ${statusExpression} == PollerStatus::Succeeded {\n`
    let responseBodyExpr = 'body.clone()';
    if (method.finalResultStrategy.propertyName !== undefined) {
      responseBodyExpr = 'body';
      if (bodyFormat === 'json') {
        body += `${indent.get()}let body = azure_core::http::response::ResponseBody::from_bytes(`
          + `body.json::<azure_core::Value>()?[${JSON.stringify(method.finalResultStrategy.propertyName)}].to_string());\n`;
      }
    }
    body += `${indent.get()}final_rsp = Some(RawResponse::from_bytes(status, headers.clone(), ${responseBodyExpr}));\n`;
    body += `}\n`;
  }

  body += `${indent.get()}let rsp = RawResponse::from_bytes(status, headers, body).into();\n`

  const arms: helpers.matchArm[] = [];

  arms.push({
    pattern: `PollerStatus::Succeeded`,
    body: (indent) => {
      let body = `{\n`
        + `${indent.push().get()}PollerResult::Succeeded {\n`
        + `${indent.push().get()}response: rsp,\n`
        + `${indent.get()}target: Box::new(move || {\n`
        + `${indent.push().get()}Box::pin(async move {\n`;

      if (method.finalResultStrategy.kind === 'header' && inlineResult) {
        use.add('azure_core::error', 'Error', 'ErrorKind');
        body += `Ok(final_rsp.ok_or_else(|| { Error::new(ErrorKind::Other, "missing final response")})?.into())\n`
      } else {
        body += declareRequest(indent, use, method, paramGroups, initialRequestResult.requestVarName, 'final_link', true, '')
          + `Ok(pipeline.send(&ctx, &mut ${initialRequestResult.requestVarName}, None).await?.into())\n`
      }
      body += `${indent.pop().get()}})\n`
        + `${indent.get()}}),\n`
        + `${indent.pop().get()}}`
        + `${indent.pop().get()}}`;

      return body;
    }
  });

  arms.push({
    pattern: 'PollerStatus::Failed | PollerStatus::Canceled',
    body: (indent) => {
      return `${indent.get()}response: rsp`;
    },
    returns: 'PollerResult::Done'
  });

  arms.push({
    pattern: '_',
    body: (indent) => `${indent.get()}response: rsp, retry_after, continuation\n`,
    returns: 'PollerResult::InProgress',
  });

  body += `${indent.get()}Ok(${helpers.buildMatch(indent, statusExpression, arms)})\n`;
  body += `${indent.pop().get()}})\n`; // end async move
  body += `${indent.pop().get()}},\n`; // end move
  body += `${indent.pop().get()} Some(options.method_options),))`; // end Ok/Poller::new

  return body;
}

/**
 * returns the code to use when populating a header/path/query value
 * from a parameter of that type. this will include any borrowing of
 * the parameter (or its calculated result) as required.
 * 
 * if the param's type is a String, then the return value is simply the
 * param's name. the non-String cases require some kind of conversion.
 * this could simply be a to_string() call, e.g. "paramName.to_string()".
 * other cases might be more complex.
 * 
 * @param use the use statement builder currently in scope
 * @param param the param for which to get the value
 * @param fromSelf applicable for client params. when true, the prefix "self." is included
 * @param neverBorrow indicates that the borrowing calculation should be skipped
 * @param overrideParamName optional value to use as the parameter name instead of param.name
 * @returns the code to use for the param's value
 */
function getHeaderPathQueryParamValue(use: Use, param: HeaderParamType | PathParamType | QueryParamType, fromSelf: boolean, neverBorrow: boolean, overrideParamName?: string): string {
  let paramName = param.name;
  // when fromSelf is false we assume that there's a local with the same name.
  // e.g. in pageable methods where we need to clone the params so they can be
  // passed to a future that can outlive the calling method.
  if (param.location === 'client' && fromSelf) {
    paramName = 'self.' + paramName;
  } else if (overrideParamName) {
    paramName = overrideParamName;
  } else if (param.group) {
    paramName = qualifiedParamName(param);
  }

  const encodeBytes = function (type: rust.EncodedBytes, param?: string): string {
    const encoding = helpers.getBytesEncodingMethod(type.encoding, 'encode', use);
    if (param) {
      return `${encoding}(${param})`;
    }
    return encoding;
  };

  const encodeDateTime = function (type: rust.OffsetDateTime, paramName: string): string {
    const encoding = helpers.getDateTimeEncodingMethod(type.encoding, 'to', use);
    switch (type.encoding) {
      case 'rfc3339':
      case 'rfc7231': {
        return `${encoding}(${param.type.kind === 'ref' ? '' : '&'}${paramName})`;
      }
      case 'unix_time':
        return `${paramName}.${encoding}.to_string()`;
      default:
        // rfc3339-fixed-width isn't applicable here (it has a very specific use case)
        throw new CodegenError('InternalError', `unexpected date-time encoding ${type.encoding}`);
    }
  };

  // this will contain the final text for
  // retrieving the param value. this will include
  // any required conversions and/or borrowing
  let paramValue: string;

  // contains the result from calculating if the
  // param requires borrowing.
  let mustBorrow = !helpers.isQueryParameter(param);

  const isGrouped = !!param.group;

  const paramType = helpers.unwrapType(param.type);
  // we want multi to hit the else case so the necessary conversions etc can happen
  if ((param.kind === 'headerCollection' || param.kind === 'queryCollection') && param.format !== 'multi') {
    if (paramType.kind === 'String' || paramType.kind === 'str') {
      paramValue = `${paramName}.join("${getCollectionDelimiter(param.format)}")`;
    } else {
      // convert the items to strings
      let strConv: string;
      switch (paramType.kind) {
        case 'encodedBytes':
          strConv = encodeBytes(paramType);
          break;
        case 'offsetDateTime':
          strConv = `|i| ${encodeDateTime(paramType, 'i')}`;
          break;
        default:
          strConv = '|i| i.to_string()';
      }

      paramValue = `${paramName}.iter().map(${strConv}).collect::<Vec<String>>().join("${getCollectionDelimiter(param.format)}")`;
    }
  } else {
    switch (paramType.kind) {
      case 'String':
        paramValue = paramName;
        // if the param is on the client or in a group struct, then we must borrow
        mustBorrow = isGrouped || (param.location === 'client' && fromSelf);
        break;
      case 'str':
        paramValue = paramName;
        // str is already borrowed
        mustBorrow = false;
        break;
      case 'decimal':
      case 'Etag':
      case 'external':
        // NOTE: for external we're assuming the type provides a to_string() implementation
        paramValue = `${paramName}.to_string()`;
        break;
      case 'encodedBytes':
        paramValue = encodeBytes(paramType, paramName);
        break;
      case 'enum':
      case 'scalar':
        if (isEnumString(paramType) && (helpers.isPathParameter(param) || helpers.isQueryParameter(param))) {
          // append_pair and path.replace() want a reference to the string
          paramValue = (param.location === 'client' && fromSelf) ? `${paramName}.as_str()` : `${paramName}.as_ref()`;
          // as_ref() elides the need to borrow
          mustBorrow = false;
        } else {
          paramValue = `${paramName}.to_string()`;
        }
        break;
      case 'enumValue':
        paramValue = `${paramType.type.name}::${paramType.name}.to_string()`;
        break;
      case 'literal':
        paramValue = `"${paramType.value}"`;
        mustBorrow = false;
        break;
      case 'offsetDateTime':
        paramValue = encodeDateTime(paramType, paramName);
        break;
      default:
        throw new CodegenError('InternalError', `unhandled ${param.kind} param type kind ${paramType.kind}`);
    }
  }

  switch (param.kind) {
    case 'headerCollection':
    case 'headerHashMap':
    case 'headerScalar':
      // for non-copyable params (e.g. String), we need to borrow them if they're on the
      // client, in a group struct, or we're in a closure and the param is required (header params are always owned)
      mustBorrow = nonCopyableType(param.type) && (isGrouped || param.location === 'client' || (!fromSelf && !param.optional));
      break;
  }

  return `${mustBorrow && !neverBorrow ? '&' : ''}${paramValue}`;
}

/**
 * returns the delimiter character for the provided format type
 * 
 * @param format the format collection type
 * @returns the delimiter character
 */
function getCollectionDelimiter(format: rust.CollectionFormat): string {
  switch (format) {
    case 'csv':
      return ',';
    case 'pipes':
      return '|';
    case 'ssv':
      return ' ';
    case 'tsv':
      return '\t';
  }
}

/** returns true if the type isn't copyable thus needs to be cloned or borrowed */
function nonCopyableType(type: rust.Type): boolean {
  const unwrappedType = utils.unwrapOption(type);
  switch (unwrappedType.kind) {
    case 'Etag':
    case 'String':
    case 'Url':
    case 'external':
    case 'hashmap':
    case 'Vec':
      return true;
    default:
      return false;
  }
}

/**
 * returns an instantiation of pipeline options or None
 * if no options are required.
 * 
 * @param indent the indentation helper currently in scope
 * @param use the use statement builder currently in scope
 * @param method the method for which to construct the pipeline options
 * @returns the pipeline options text
 */
function getPipelineOptions(indent: helpers.indentation, use: Use, method: ClientMethod): string {
  let options = '';
  if (method.statusCodes.length != 0) {
    let pipelineOptions: string;
    switch (method.returns.type.kind) {
      case 'asyncResponse':
        pipelineOptions = 'PipelineStreamOptions';
        break;
      default:
        pipelineOptions = 'PipelineSendOptions';
        break;
    }
    use.add("azure_core::http", pipelineOptions);
    use.add("azure_core::error", "CheckSuccessOptions");
    options += `Some(${pipelineOptions} {\n`;
    indent.push();
    options += `${indent.get()}check_success: CheckSuccessOptions{ success_codes: &[${method.statusCodes.join(', ')}]},\n`;
    options += `${indent.get()}..Default::default()\n`;
    options += `${indent.pop().get()}})`;
    return options;
  } else {
    return 'None';
  }
}

/** narrows type to an Enum type IFF its underlying type is String within the conditional block */
function isEnumString(type: rust.Type): type is rust.Enum {
  const unwrapped = helpers.unwrapType(type);
  return unwrapped.kind === 'enum' && unwrapped.type === 'String';
}

/** returns the qualified name for a param, prefixing with the group name when the param belongs to a parameter group */
function qualifiedParamName(param: rust.MethodParameter): string {
  return param.group ? `${param.group.name}.${param.name}` : param.name;
}
