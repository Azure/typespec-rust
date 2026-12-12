/*---------------------------------------------------------------------------------------------
*  Copyright (c) Microsoft Corporation. All rights reserved.
*  Licensed under the MIT License. See License.txt in the project root for license information.
*--------------------------------------------------------------------------------------------*/

import * as tcgc from '@azure-tools/typespec-client-generator-core';
import type { ExternalType, ResponseHeadersTrait } from '../codemodel/index.js';
import * as utils from '../utils/utils.js';

/** Assigns unique names to the response header traits re-exported by a single models module. */
export function assignResponseHeaderTraitNames(
  responseTraits: Array<ResponseHeadersTrait>,
  usedNames: Array<string>,
  externalName: (type: ExternalType) => string = type => type.name,
): void {
  const assignName = (candidates: Array<string>, traits: Array<ResponseHeadersTrait>): void => {
    const name = utils.getUniqueName(usedNames, candidates);
    usedNames.push(name);
    traits.forEach(trait => trait.name = name);
  };

  const traits = new Map<string, Map<string, Array<ResponseHeadersTrait>>>();
  for (const trait of responseTraits) {
    const implFor = trait.implFor;
    const type = implFor.kind === 'response' ? implFor.content : implFor.kind === 'asyncResponse' ? implFor.type : implFor;
    const format = implFor.kind === 'response' ? implFor.format : implFor.kind === 'asyncResponse' ? 'AsyncResponse' : 'ResponseUnion';
    const path = type.kind === 'external' ? type.path : type.kind === 'marker' ? '' : utils.buildImportPath(trait.module, type.module);
    const identity = `${format}:${path}::${type.name}`;
    const name = type.kind === 'external' ? externalName(type) : type.name;
    const baseName = name === type.name && trait.name ? trait.name : `${name}Headers`;
    let implementations = traits.get(baseName);
    if (!implementations) {
      implementations = new Map();
      traits.set(baseName, implementations);
    }
    let matchingTraits = implementations.get(identity);
    if (!matchingTraits) {
      matchingTraits = [];
      implementations.set(identity, matchingTraits);
    }
    matchingTraits.push(trait);
  }

  // Reserve direct <Type>Headers names before adding a format to any name.
  const alternates = new Array<{ candidates: Array<string>; traits: Array<ResponseHeadersTrait> }>();
  for (const [baseName, implementations] of [...traits.entries()].sort(([a], [b]) => utils.sortAscending(a, b))) {
    if (implementations.size === 1) {
      assignName([baseName], implementations.values().next().value!);
      continue;
    }

    const typeName = baseName.slice(0, -'Headers'.length);
    for (const [identity, matchingTraits] of [...implementations.entries()].sort(([a], [b]) => utils.sortAscending(a, b))) {
      const format = identity.slice(0, identity.indexOf(':'));
      if (format === 'JsonFormat' && !usedNames.includes(baseName)) {
        assignName([baseName], matchingTraits);
      } else {
        const formatName = format.replace(/Format$/, '');
        alternates.push({ candidates: [`${typeName}${formatName}Headers`, `${typeName}${formatName}ResponseHeaders`], traits: matchingTraits });
      }
    }
  }
  for (const { candidates, traits } of alternates) {
    assignName(candidates, traits);
  }
}

/**
 * if name is a reserved word, append the suffix and return the result, else return name.
 * the suffix indicates the context in which name appears
 * 
 * @param name the name to potentially fix up
 * @param suffix the context in which name appears
 * @param extraWords optional set of additional reserved words
 * @returns the fixed up name. can be the original value if no fix-up was required
 */
export function getEscapedReservedName(name: string, suffix: 'fn' | 'param' | 'prop', extraWords?: Set<string>): string {
  if (reservedWords.has(name) || extraWords?.has(name)) {
    name = `${name}_${suffix}`;
  }
  return name;
}

// https://doc.rust-lang.org/reference/keywords.html
const reservedWords = new Set<string>(
  [
    // strict keywords
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum', 'extern', 'false', 'fn',
    'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return', 'self',
    'Self', 'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while',

    // reserved keywords
    'abstract', 'become', 'box', 'do', 'final', 'macro', 'override', 'priv', 'try', 'typeof', 'unsized', 'virtual', 'yield',

    // weak keywords
    'macro_rules', 'union', '\'static',
  ]
);

/**
 * fixes up enum value names to follow Rust conventions
 * 
 * @param enumValue the enum value type to fix up
 * @returns the fixed up name. can be the original value if no fix-up was required
 */
export function fixUpEnumValueName(enumValue: tcgc.SdkEnumValueType): string {
  return fixUpEnumValueNameWorker(enumValue.name);
}

/**
 * split out from fixUpEnumValueName for testing purposes.
 * don't call this directly, call fixUpEnumValueName instead.
 * 
 * @param name the enum value name
 * @returns the fixed up name. can be the original value if no fix-up was required
 */
export function fixUpEnumValueNameWorker(name: string): string {
  const chunks = utils.deconstruct(name).map((each) => utils.capitalize(each));
  let fixedName = chunks[0];
  for (let i = 1; i < chunks.length; ++i) {
    const chunk = chunks[i];
    const prevChunk = chunks[i - 1];

    if (chunk.match(/^\d+/) && prevChunk.match(/\d+$/)) {
      // concatenating something like 3.14 or v2022-01
      fixedName += `_${chunk}`;
    } else {
      fixedName += chunk;
    }
  }

  if (fixedName.match(/^\d/)) {
    fixedName = `INVLD_IDENTIFIER_${fixedName}`;
  }

  return fixedName;
}
