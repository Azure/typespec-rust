/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getUniqueName, pascalCase, sortAscending } from './utils.js';

/**
 * resolves deterministic local names without changing canonical type identities.
 * unambiguous types retain their short names. when names collide, a unique type
 * whose root starts with azure_ retains its short name; all others use their full
 * qualified path in PascalCase, with a numeric suffix if necessary.
 *
 * @param types the canonical names and module paths of the types in scope
 * @param reservedNames the local names that cannot be assigned to these types
 * @returns a map from fully qualified type identities to collision-free local names
 */
export function resolveQualifiedTypeNames(types: ReadonlyArray<{ name: string; path: string }>, reservedNames: ReadonlyArray<string> = []): Map<string, string> {
  const groups = new Map<string, Map<string, { name: string; path: string }>>();
  for (const type of types) {
    let group = groups.get(type.name);
    if (!group) {
      group = new Map();
      groups.set(type.name, group);
    }
    group.set(`${type.path}::${type.name}`, type);
  }

  const names = new Map<string, string>();
  const usedNames = [...reservedNames];
  const conflicts = new Array<[string, { name: string; path: string }]>();
  for (const [name, group] of [...groups].sort(([a], [b]) => sortAscending(a, b))) {
    const entries = [...group].sort(([a], [b]) => sortAscending(a, b));
    const preferred = entries.filter(([, type]) => type.path.split('::')[0].startsWith('azure_'));
    const shortName = usedNames.includes(name) ? undefined : entries.length === 1 ? entries[0] : preferred.length === 1 ? preferred[0] : undefined;
    if (shortName) {
      names.set(shortName[0], name);
      usedNames.push(name);
    }
    conflicts.push(...entries.filter(([identity]) => identity !== shortName?.[0]));
  }

  for (const [identity, type] of conflicts) {
    const qualifiedName = `${type.path.split('::').map(part => pascalCase(part, false)).join('')}${type.name}`;
    const name = getUniqueName(usedNames, [qualifiedName], '');
    usedNames.push(name);
    names.set(identity, name);
  }
  return names;
}
