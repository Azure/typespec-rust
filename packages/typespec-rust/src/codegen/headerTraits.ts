/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { emitHeaderTraitDocExample } from './docTests.js';
import { HeaderTypeScope } from './headerTypeScope.js';
import { CodegenError } from './errors.js';
import * as helpers from './helpers.js';
import { Use } from './use.js';
import * as rust from '../codemodel/index.js';
import * as utils from '../utils/utils.js';

/**
 * returns the emitted header traits, or undefined if there
 * are no header traits.
 * the header traits provide access to typed response headers
 * 
 * @param module the module for which to emit header traits
 * @returns the header traits content or undefined
 */
export function emitHeaderTraits(module: rust.ModuleContainer): helpers.Module | undefined {
  const srcTraits = new Map<string, Array<rust.ResponseHeadersTrait>>();

  for (const client of module.clients) {
    for (const method of client.methods) {
      if (method.kind === 'clientaccessor') {
        continue;
      } else if (method.responseHeaders) {
        let entry = srcTraits.get(method.responseHeaders.name);
        if (!entry) {
          entry = new Array<rust.ResponseHeadersTrait>();
          srcTraits.set(method.responseHeaders.name, entry);
        }
        entry.push(method.responseHeaders);
      }
    }
  }

  if (srcTraits.size === 0) {
    return undefined;
  }
  const scope = new HeaderTypeScope(module);

  const headers = new Array<rust.ResponseHeader>();
  const traits = new Array<rust.ResponseHeadersTrait>();

  /** adds response headers to headers, avoiding duplicates */
  const addHeaders = function (...responseHeaders: Array<rust.ResponseHeader>): void {
    for (const responseHeader of responseHeaders) {
      if (!headers.find(v => v.header === responseHeader.header)) {
        headers.push(responseHeader);
      }
    }
  };

  for (const srcTrait of srcTraits.values()) {
    if (srcTrait.length === 1) {
      // no traits to merge, just add and move on
      traits.push(srcTrait[0]);
      addHeaders(...srcTrait[0].headers);
      continue;
    }

    // for traits with multiple impls, merge them into a single trait
    const mergedHeaders = new Array<rust.ResponseHeader>();
    let mergedDocs = '/// Provides access to typed response headers for the following methods:\n';
    let module: rust.ModuleContainer | undefined;
    for (const src of srcTrait) {
      mergedDocs += `/// * ${src.docs}\n`;
      if (!module) {
        module = src.module;
      } else if (module !== src.module) {
        throw new CodegenError('InternalError', 'cannot merge header traits from different modules');
      }

      for (const responseHeader of src.headers) {
        const matchingHeader = mergedHeaders.find(h => h.header === responseHeader.header);
        if (!matchingHeader) {
          mergedHeaders.push(responseHeader);
        } else if (matchingHeader.type !== responseHeader.type) {
          // overlapping headers with different types
          throw new CodegenError('InternalError', 'overlapping headers');
        }
      }
    }

    const mergedTrait = new rust.ResponseHeadersTrait(srcTrait[0].name, srcTrait[0].implFor, mergedDocs, srcTrait[0].visibility, module!);
    mergedTrait.headers = mergedHeaders;
    traits.push(mergedTrait);
    addHeaders(...mergedHeaders);
  }

  headers.sort((a: rust.ResponseHeader, b: rust.ResponseHeader) => utils.sortAscending(getHeaderConstName(a), getHeaderConstName(b)));
  traits.sort((a: rust.ResponseHeadersTrait, b: rust.ResponseHeadersTrait) => utils.sortAscending(a.name, b.name));

  // this specializes literals to return the value's underlying type
  const getTypeDeclaration = function (type: rust.Type): string {
    if (type.kind === 'literal') {
      switch (typeof type.value) {
        case 'boolean':
          return 'bool';
        case 'number':
          return 'i64';
        case 'string':
          return 'String';
        default:
          throw new CodegenError('InternalError', `unhandled literal type ${typeof type.value}`);
      }
    } else {
      return scope.declaration(type);
    }
  };

  const getHeaderMethodName = function (header: rust.ResponseHeader): string {
    let resultType: string;
    switch (header.kind) {
      case 'responseHeaderHashMap':
        // HashMaps aren't wrapped in an Option<T> as an
        // empty HashMap communicates the same thing.
        resultType = getTypeDeclaration(header.type);
        break;
      case 'responseHeaderScalar':
        resultType = `Option<${getTypeDeclaration(header.type)}>`;
        break;
    }
    return `fn ${header.name}(&self) -> Result<${resultType}>`;
  };

  const use = new Use(module, 'modelsOther');
  use.add('azure_core', 'Result');
  use.add('azure_core::http', 'headers::HeaderName');
  if (traits.some(trait => trait.implFor.kind === 'response')) {
    use.add('azure_core::http', 'Response');
  }

  const indent = new helpers.indentation();

  let body = '';
  for (const header of headers) {
    const headerValue = header.header.toLowerCase();
    switch (header.kind) {
      case 'responseHeaderHashMap':
        // we add a trailing - as the entire str prefix will be stripped off
        body += `const ${getHeaderConstName(header)}: &str = "${headerValue}-";\n`;
        break;
      case 'responseHeaderScalar':
        body += `const ${getHeaderConstName(header)}: HeaderName = HeaderName::from_static("${headerValue}");\n`;
    }
  }

  for (const trait of traits) {
    if (trait.docs.startsWith('///')) {
      // this trait was merged earlier so the doc comments are already baked
      body += trait.docs;
    } else {
      body += `\n/// Provides access to typed response headers for ${trait.docs}\n`;
      body += `///\n`;
      body += `/// # Examples\n`;
      body += `///\n`;
      body += emitHeaderTraitDocExample(trait, undefined, scope);
    }
    if (/_\d/.test(trait.name)) {
      body += '#[allow(non_camel_case_types)]\n';
    }
    body += `${helpers.emitVisibility(trait.visibility)}trait ${trait.name}: private::Sealed {\n`;
    for (const header of trait.headers) {
      scope.add(use, header.type);
      body += `${indent.get()}${getHeaderMethodName(header)};\n`;
    }
    body += '}\n\n';

    scope.add(use, trait.implFor);
    body += `impl ${trait.name} for ${scope.declaration(trait.implFor)} {\n`;
    for (const header of trait.headers) {
      body += helpers.formatDocComment(header.docs);
      body += `${indent.get()}${getHeaderMethodName(header)} {\n`;
      body += getHeaderDeserialization(indent.push(), use, header);
      body += `${indent.pop().get()}}\n\n`;
    }
    body += '}\n\n';
  }

  let content = helpers.contentPreamble();
  content += use.text();
  content += body;
  content += getSealedImpls(module, traits, scope);

  return {
    name: 'header_traits',
    content: content,
    visibility: 'pubUse',
  };
}

/**
 * creates the name to use for a header constant
 * e.g. header Content-Type becomes CONTENT_TYPE
 * 
 * @param header the name of the header
 * @returns the header constant
 */
function getHeaderConstName(header: rust.ResponseHeader): string {
  // strip off any x-ms- prefix
  const chunks = utils.deconstruct(header.header.replace(/^x-ms-/i, ''));
  return `${chunks.map(i => i.toUpperCase()).join('_')}`;
}

/**
 * returns the body of a header trait method,
 * performing any deserialization as required.
 * 
 * @param indent the indentation helper currently in scope
 * @param header the header to deserialize
 * @returns the header method body
 */
function getHeaderDeserialization(indent: helpers.indentation, use: Use, header: rust.ResponseHeader): string {
  const headerConstName = getHeaderConstName(header);

  if (header.kind === 'responseHeaderHashMap') {
    let content = `${indent.get()}let mut values = HashMap::new();\n`;
    content += `${indent.get()}for h in self.headers().iter() {\n`;
    content += `${indent.push().get()}let name = h.0.as_str();\n`;
    content += `${indent.get()}${helpers.buildIfBlock(indent, {
      condition: `name.len() > ${headerConstName}.len() && name.starts_with(${headerConstName})`,
      body: (indent) => `${indent.get()}values.insert(name[${headerConstName}.len()..].to_owned(), h.1.as_str().to_owned());\n`,
    })}`;
    content += `${indent.pop().get()}}\n`; // end for
    content += 'Ok(values)\n';
    return content;
  }

  use.add('azure_core::http', 'headers::Headers');

  switch (header.type.kind) {
    case 'encodedBytes': {
      const decoder = helpers.getBytesEncodingMethod(header.type.encoding, 'decode', use);
      return `${indent.get()}Headers::get_optional_with(self.headers(), &${headerConstName}, |h| ${decoder}(h.as_str()))\n`;
    }
    case 'Etag':
    case 'enum':
    case 'scalar':
    case 'String':
      return `${indent.get()}Headers::get_optional_as(self.headers(), &${headerConstName})\n`
    case 'offsetDateTime': {
      const timeParse = `parse_${header.type.encoding}`;
      use.add('azure_core', `time::${timeParse}`);
      return `${indent.get()}Headers::get_optional_with(self.headers(), &${headerConstName}, |h| ${timeParse}(h.as_str()))\n`;
    }
    default:
      return `${indent.get()}todo!();\n`;
  }
}

/**
 * returns the mod private {...} section used to seal the header traits.
 * 
 * @param module the module being processed
 * @param traitDefs the trait definitions to seal
 * @param scope the type aliases used by the containing module
 * @returns the private mod definition
 */
function getSealedImpls(module: rust.ModuleContainer, traitDefs: Array<rust.ResponseHeadersTrait>, scope: HeaderTypeScope): string {
  // we set nestedModAssumesTypesInParentScope to true as all of the types
  // required in this mod are already in scope within our parent mod.
  const use = new Use(module, 'modelsOther');
  const indent = new helpers.indentation();
  if (traitDefs.some(trait => trait.implFor.kind === 'response')) {
    use.add('azure_core::http', 'Response');
  }

  const implsFor = new Array<string>();
  for (const traitDef of traitDefs) {
    scope.add(use, traitDef.implFor);
    implsFor.push(`impl Sealed for ${scope.declaration(traitDef.implFor)} {}`);
  }

  implsFor.sort();

  let content = '\nmod private {\n';
  content += use.text(indent);
  content += `${indent.get()}pub trait Sealed {}\n\n`;
  for (const implFor of implsFor) {
    content += `${indent.get()}${implFor}\n`;
  }
  content += '}\n\n'; // end mod private

  return content;
}
