const tokens = (text) => [...new Set(String(text).normalize('NFKC').toLocaleLowerCase('en').match(/[\p{L}\p{N}_-]+/gu) || [])].slice(0, 30);

/** Local lexical search. Filtering happens before matching or scoring. */
export function searchContext(records, { projectId, query = '', status = 'confirmed', limit = 40 } = {}) {
  if (!Array.isArray(records) || typeof projectId !== 'string' || !projectId) return [];
  const phrase = String(query).slice(0, 1000).normalize('NFKC').toLocaleLowerCase('en').trim();
  const words = tokens(phrase);
  const cap = Math.max(1, Math.min(200, Number.isInteger(limit) ? limit : 40));
  return records.filter((r) => r && r.projectId === projectId && (r.scope === undefined || r.scope === 'project') && (status === 'all' || r.status === status))
    .map((record) => {
      const title = String(record.title || '').normalize('NFKC').toLocaleLowerCase('en');
      const content = String(record.content || '').normalize('NFKC').toLocaleLowerCase('en');
      const titleTerms = new Set(tokens(title));
      const contentTerms = new Set(content.match(/[\p{L}\p{N}_-]+/gu) || []);
      const matchedTerms = words.filter((word) => titleTerms.has(word) || contentTerms.has(word));
      const exactTitle = Boolean(phrase && title.includes(phrase));
      const exactBody = Boolean(phrase && content.includes(phrase));
      const score = (exactTitle ? 20 : 0) + (exactBody ? 5 : 0) + matchedTerms.reduce((sum, word) => sum + (titleTerms.has(word) ? 4 : 1), 0);
      return { record, score, matchedTerms, reason: !phrase ? 'Saved in this project' : exactTitle ? 'Title matches your search' : exactBody ? 'Text matches your search' : matchedTerms.length + ' matching search term' + (matchedTerms.length === 1 ? '' : 's') };
    })
    .filter((result) => !phrase || result.score > 0)
    .sort((a, b) => b.score - a.score || String(b.record.createdAt || '').localeCompare(String(a.record.createdAt || '')) || String(a.record.id).localeCompare(String(b.record.id)))
    .slice(0, cap);
}
