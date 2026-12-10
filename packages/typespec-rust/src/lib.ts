/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createTypeSpecLibrary, JSONSchemaType, paramMessage } from '@typespec/compiler';

/** The public Rust emitter options */
export interface RustEmitterOptions {
  /** The name of the generated Rust crate */
  'crate-name': string;
  /** The version of the generated Rust crate. Defaults to 0.1.0 */
  'crate-version'?: string;
  /** Whether to generate fake servers. Defaults to false */
  'generate-fakes'?: boolean;
  /** Whether to skip emitting client constructors and their options type. Defaults to false */
  'omit-constructors': boolean;
  /** Whether to overwrite an existing Cargo.toml file. Defaults to false */
  'overwrite-cargo-toml': boolean;
  /** Whether to overwrite an existing lib.rs file. Defaults to false */
  'overwrite-lib-rs': boolean;
  /** Deprecated. Documentation links are always generated. This option has no effect. */
  'temp-omit-doc-links'?: boolean;
  /** Whether to emit TryFrom for error types */
  'emit-error-traits': boolean;
}

const EmitterOptionsSchema: JSONSchemaType<RustEmitterOptions> = {
  type: 'object',
  additionalProperties: true,
  properties: {
    'crate-name': { 
      type: 'string', 
      nullable: false,
      description: 'The name of the generated Rust crate'
    },
    'crate-version': { 
      type: 'string', 
      nullable: true,
      default: '0.1.0',
      description: 'The version of the generated Rust crate. Defaults to 0.1.0'
    },
    'omit-constructors': {
      type: 'boolean',
      nullable: false,
      default: false,
      description: 'Whether to skip emitting client constructors and their options type. Defaults to false'
    },
    'generate-fakes': {
      type: 'boolean',
      nullable: true,
      default: false,
      description: 'Whether to generate fake servers. Defaults to false'
    },
    'overwrite-cargo-toml': { 
      type: 'boolean', 
      nullable: false, 
      default: false,
      description: 'Whether to overwrite an existing Cargo.toml file. Defaults to false'
    },
    'overwrite-lib-rs': { 
      type: 'boolean', 
      nullable: false, 
      default: false,
      description: 'Whether to overwrite an existing lib.rs file. Defaults to false'
    },
    'temp-omit-doc-links': { 
      type: 'boolean', 
      nullable: true,
      description: 'Deprecated. Documentation links are always generated. This option has no effect.'
    },
    'emit-error-traits': {
      type: 'boolean',
      nullable: false,
      default: false,
      description: 'Whether to emit traits for error types. Defaults to false'
    },
  },
  required: [
    'crate-name',
  ],
};

const libDef = {
  name: '@azure-tools/typespec-rust',
  diagnostics: {
    'DeprecatedOption': {
      severity: 'warning',
      messages: {
        default: 'The "temp-omit-doc-links" emitter option is deprecated and has no effect. Documentation links are always generated. Remove this option from your configuration.'
      }
    },
    'InternalError': {
      severity: 'error',
      messages: {
        default: paramMessage`The emitter encountered an internal error during preprocessing. Please open an issue at https://github.com/Azure/typespec-rust/issues and include the complete error message.\n${'message'}\n${'stack'}`
      }
    },
    'InvalidArgument': {
      severity: 'error',
      messages: {
        default: paramMessage`Invalid arguments were passed to the emitter.\n${'message'}`
      }
    },
    'NameCollision': {
      severity: 'error',
      messages: {
        default: paramMessage`The emitter automatically renamed one or more items which resulted in a name collision. Please update the client.tsp to rename the type(s) to avoid the collision.\n${'message'}`
      }
    },
    'UnsupportedTsp': {
      severity: 'error',
      messages: {
        default: paramMessage`The emitter encountered a TypeSpec definition that is currently not supported.\n${'stack'}`
      }
    }
  },
  emitter: {
    options: EmitterOptionsSchema,
  },
} as const;

export const $lib = createTypeSpecLibrary(libDef);
/* eslint-disable-next-line @typescript-eslint/unbound-method */
export const { reportDiagnostic, createStateSymbol, getTracer } = $lib;
