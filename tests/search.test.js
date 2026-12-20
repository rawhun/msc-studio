import test from 'node:test';
import assert from 'node:assert/strict';
import { searchContext } from '../src/search.js';

const records = [
  { id: 'one', projectId: 'p', scope: 'project', title: 'Brand palette', content: 'Forest green and warm ivory.', status: 'confirmed', createdAt: '2026-01-01' },
  { id: 'two', projectId: 'p', title: 'Accessibility', content: 'Keyboard navigation. Brand palette retained.', status: 'confirmed', createdAt: '2026-01-02' },
  { id: 'foreign', projectId: 'other', title: 'Brand palette secret', content: 'Forest green', status: 'confirmed' },
  { id: 'profile', projectId: 'p', scope: 'profile', title: 'Brand palette', content: 'private', status: 'confirmed' },
  { id: 'revoked', projectId: 'p', title: 'Old brand palette', content: 'red', status: 'revoked' }
];
test('search filters project, scope and lifecycle before ranking', () => {
  assert.deepEqual(searchContext(records, { projectId: 'p', query: 'brand palette' }).map((x) => x.record.id), ['one', 'two']);
  assert.equal(searchContext(records, { projectId: 'p', query: 'private secret' }).length, 0);
  assert.equal(searchContext(records, { projectId: 'p', query: 'red', status: 'all' })[0].record.id, 'revoked');
});
test('lexical matching is Unicode normalized and deterministic with explanations', () => {
  const source = [{ id: 'u', projectId: 'p', title: 'Ｃａｆé', content: 'Café design', status: 'confirmed' }];
  const result = searchContext(source, { projectId: 'p', query: 'café' });
  assert.equal(result[0].reason, 'Title matches your search');
  assert.deepEqual(result[0].matchedTerms, ['café']);
  assert.deepEqual(searchContext(records, { projectId: 'p' }).map((x) => x.record.id), ['two', 'one']);
  assert.equal(records[0].score, undefined);
});
test('limits and invalid input cannot expose records outside the selected project', () => {
  assert.deepEqual(searchContext(records, {}), []);
  assert.deepEqual(searchContext(null, { projectId: 'p' }), []);
  assert.equal(searchContext(records, { projectId: 'p', limit: 1 }).length, 1);
  assert.equal(searchContext(records, { projectId: 'p', query: 'no-match' }).length, 0);
});
