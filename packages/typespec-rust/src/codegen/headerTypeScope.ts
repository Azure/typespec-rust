/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as helpers from './helpers.js';
import { Use } from './use.js';
import * as rust from '../codemodel/index.js';
import { resolveQualifiedTypeNames } from '../utils/qualifiedTypeNames.js';

/** Local type aliases shared by response-header implementations and their examples. */
export class HeaderTypeScope {
  private readonly names: Map<string, string>;

  constructor(module: rust.ModuleContainer) {
    const types = new Array<rust.ExternalType>();
    const reservedNames = ['Result', 'Response', 'AsyncResponse', 'HeaderName', 'Headers', 'Sealed', 'JsonFormat', 'XmlFormat', 'NoFormat'];
    reservedNames.push(...module.models.map(type => type.name), ...module.enums.map(type => type.name), ...module.unions.map(type => type.name));
    const collect = (type: rust.Type): void => {
      if (type.kind === 'external') {
        types.push(type);
      } else {
        if ('name' in type) {
          reservedNames.push(type.name);
        }
        if ('content' in type) {
          collect(type.content);
        } else if ('type' in type && typeof type.type === 'object') {
          collect(type.type);
        }
      }
    };
    for (const client of module.clients) {
      for (const method of client.methods) {
        if (method.kind !== 'clientaccessor' && method.responseHeaders) {
          const trait = method.responseHeaders;
          reservedNames.push(trait.name);
          collect(trait.implFor);
          trait.headers.forEach(header => collect(header.type));
        }
      }
    }
    this.names = resolveQualifiedTypeNames(types, reservedNames);
  }

  name(type: rust.ExternalType): string {
    return this.names.get(`${type.path}::${type.name}`) ?? type.name;
  }

  declaration(type: rust.Type): string {
    return helpers.getTypeDeclaration(this.transform(type, false));
  }

  add(use: Use, type: rust.Type): void {
    use.addForType(this.transform(type, true));
  }

  private transform(type: rust.Type, importing: boolean): rust.Type {
    if (type.kind === 'external') {
      const name = this.name(type);
      return { ...type, name: importing && name !== type.name ? `${type.name} as ${name}` : name };
    } else if ('content' in type) {
      return { ...type, content: this.transform(type.content, importing) } as rust.Type;
    } else if ('type' in type && typeof type.type === 'object') {
      return { ...type, type: this.transform(type.type, importing) } as rust.Type;
    }
    return type;
  }
}
