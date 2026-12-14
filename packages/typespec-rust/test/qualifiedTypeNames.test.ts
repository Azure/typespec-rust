/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { resolveQualifiedTypeNames } from '../src/utils/qualifiedTypeNames.js';

describe('qualified type names', () => {
  it('preserves unambiguous names and canonical identities', () => {
    const type = { path: 'std::time', name: 'Duration' };
    expect([...resolveQualifiedTypeNames([type, type])]).toEqual([['std::time::Duration', 'Duration']]);
    expect(type).toEqual({ path: 'std::time', name: 'Duration' });
  });

  it('prefers the Azure type when leaf names collide', () => {
    expect([...resolveQualifiedTypeNames([
      { path: 'time', name: 'Duration' },
      { path: 'azure_core::time', name: 'Duration' },
    ])]).toEqual([
      ['azure_core::time::Duration', 'Duration'],
      ['time::Duration', 'TimeDuration'],
    ]);
  });

  it('qualifies both non-Azure types deterministically', () => {
    const types = [{ path: 'time', name: 'Duration' }, { path: 'std::time', name: 'Duration' }];
    const expected = [['std::time::Duration', 'StdTimeDuration'], ['time::Duration', 'TimeDuration']];
    expect([...resolveQualifiedTypeNames(types)]).toEqual(expected);
    expect([...resolveQualifiedTypeNames([...types].reverse())]).toEqual(expected);
  });

  it('qualifies both types when multiple Azure roots collide', () => {
    expect([...resolveQualifiedTypeNames([
      { path: 'azure_core::time', name: 'Duration' },
      { path: 'azure_other::time', name: 'Duration' },
    ])]).toEqual([
      ['azure_core::time::Duration', 'AzureCoreTimeDuration'],
      ['azure_other::time::Duration', 'AzureOtherTimeDuration'],
    ]);
  });

  it('does not give preference to nested Azure modules', () => {
    expect([...resolveQualifiedTypeNames([
      { path: 'other::azure_core::time', name: 'Duration' },
      { path: 'time', name: 'Duration' },
    ])]).toEqual([
      ['other::azure_core::time::Duration', 'OtherAzureCoreTimeDuration'],
      ['time::Duration', 'TimeDuration'],
    ]);
  });

  it('preserves every qualified path segment and repeated word', () => {
    expect([...resolveQualifiedTypeNames([
      { path: 'my_types::time_time::time', name: 'Duration' },
    ], ['Duration'])]).toEqual([
      ['my_types::time_time::time::Duration', 'MyTypesTimeTimeTimeDuration'],
    ]);
  });

  it('avoids generated names and falls back when a qualified name is reserved', () => {
    expect([...resolveQualifiedTypeNames([
      { path: 'time', name: 'Duration' },
    ], ['Duration', 'TimeDuration'])]).toEqual([['time::Duration', 'TimeDuration0']]);
    expect([...resolveQualifiedTypeNames([
      { path: 'time', name: 'Duration' },
    ], ['Duration', 'TimeDuration', 'TimeDuration0'])]).toEqual([['time::Duration', 'TimeDuration1']]);
  });

  it('reserves unambiguous names before assigning collision aliases', () => {
    expect([...resolveQualifiedTypeNames([
      { path: 'time', name: 'Duration' },
      { path: 'std::time', name: 'Duration' },
      { path: 'crate::models', name: 'TimeDuration' },
    ])]).toEqual([
      ['crate::models::TimeDuration', 'TimeDuration'],
      ['std::time::Duration', 'StdTimeDuration'],
      ['time::Duration', 'TimeDuration0'],
    ]);
  });
});
