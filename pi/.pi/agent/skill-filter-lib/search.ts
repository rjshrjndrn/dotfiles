/**
 * Small BM25 (k1 1.2, b 0.75, Lucene IDF) over skill name + description.
 * Name words count twice. Pure, no dependencies.
 */

export interface SearchDoc {
  name: string;
  description: string;
  filePath: string;
}

export interface SearchHit extends SearchDoc {
  score: number;
}

interface Entry {
  doc: SearchDoc;
  tf: Map<string, number>;
  length: number;
}

export interface SkillIndex {
  entries: Entry[];
  df: Map<string, number>;
  avgLength: number;
}

const K1 = 1.2;
const B = 0.75;
const STOP = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "it",
  "of", "on", "or", "the", "this", "that", "to", "use", "with", "when", "you", "your", "i", "me", "my",
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

export function buildIndex(docs: SearchDoc[]): SkillIndex {
  const df = new Map<string, number>();
  const entries = docs.map((doc) => {
    const nameWords = tokenize(doc.name);
    const words = [...nameWords, ...nameWords, ...tokenize(doc.description)];
    const tf = new Map<string, number>();
    for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
    for (const w of tf.keys()) df.set(w, (df.get(w) ?? 0) + 1);
    return { doc, tf, length: words.length };
  });
  const avgLength = entries.length ? entries.reduce((n, e) => n + e.length, 0) / entries.length : 0;
  return { entries, df, avgLength };
}

export function searchSkills(index: SkillIndex, query: string, limit = 5): SearchHit[] {
  const terms = [...new Set(tokenize(query))];
  const n = index.entries.length;
  const hits: SearchHit[] = [];
  for (const e of index.entries) {
    let score = 0;
    for (const t of terms) {
      const f = e.tf.get(t);
      if (!f) continue;
      const df = index.df.get(t) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      score += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * e.length) / index.avgLength));
    }
    if (score > 0) hits.push({ ...e.doc, score });
  }
  hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return hits.slice(0, limit);
}
