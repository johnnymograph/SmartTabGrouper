// Señales de apoyo: suman a la similitud del texto, no la sustituyen.
// El mismo sitio basta para agrupar en "Balanced"; la pestaña de origen nunca basta por sí sola.
const SAME_HOST_SCORE = 0.3;
const SAME_DOMAIN_SCORE = 0.15;
const OPENER_SCORE = 0.08;
// Con el modelo, el significado ya distingue los temas dentro de un mismo sitio
const SEMANTIC_SAME_HOST_SCORE = 0.1;
const SEMANTIC_SAME_DOMAIN_SCORE = 0.05;
// Ajusta la escala del modelo para que el slider signifique lo mismo en ambos modos
const SEMANTIC_OFFSET = 0.06;

// Las palabras que aparecen en muchas pestañas pesan menos
function computeIdf(items) {
  const frequency = new Map();
  for (const item of items) {
    for (const key of item.tokens.keys()) frequency.set(key, (frequency.get(key) || 0) + 1);
  }
  return new Map([...frequency].map(([key, count]) => [key, Math.log(1 + items.length / count)]));
}

function textSimilarity(a, b, idf, sameDomain) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [key, token] of a.tokens) {
    if (sameDomain && token.isSite) continue;
    const value = token.weight * idf.get(key);
    normA += value * value;
    const other = b.tokens.get(key);
    if (other && !(sameDomain && other.isSite)) dot += value * other.weight * idf.get(key);
  }
  for (const [key, token] of b.tokens) {
    if (sameDomain && token.isSite) continue;
    normB += (token.weight * idf.get(key)) ** 2;
  }
  return dot === 0 ? 0 : dot / Math.sqrt(normA * normB);
}

// Los vectores llegan normalizados: su producto es la similitud coseno
function semanticSimilarity(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot - SEMANTIC_OFFSET;
}

export function tabSimilarity(a, b, idf) {
  const sameDomain = a.site.domain !== '' && a.site.domain === b.site.domain;
  const semantic = Boolean(a.vector && b.vector);
  const words = textSimilarity(a, b, idf, sameDomain);
  const text = semantic ? Math.max(words, semanticSimilarity(a.vector, b.vector)) : words;
  const sameHostScore = semantic ? SEMANTIC_SAME_HOST_SCORE : SAME_HOST_SCORE;
  const sameDomainScore = semantic ? SEMANTIC_SAME_DOMAIN_SCORE : SAME_DOMAIN_SCORE;
  // Un sitio ignorado no une sus pestañas: solo cuenta de qué trata cada una
  const site = !sameDomain || a.ignoredSite || b.ignoredSite ? 0 : a.site.host === b.site.host ? sameHostScore : sameDomainScore;
  const opener = a.openerTabId === b.tabId || b.openerTabId === a.tabId ? OPENER_SCORE : 0;
  return 1 - (1 - text) * (1 - site) * (1 - opener);
}

/**
 * Agrupamiento jerárquico con enlace promedio: en cada paso une los dos grupos más
 * parecidos, comparando todas sus pestañas, hasta que ninguno llega al umbral.
 * Cada item puede traer `groupId`: esos grupos ya existen, crecen pero no se unen entre sí.
 */
export function clusterTabs(items, threshold) {
  // Orden fijo para que el resultado no dependa de la posición de las pestañas
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const sorted = [...items].sort((a, b) => compare(a.url, b.url) || compare(a.title, b.title));
  const idf = computeIdf(sorted);

  const clusters = [];
  const byGroup = new Map();
  for (const item of sorted) {
    const existing = item.groupId === undefined ? undefined : byGroup.get(item.groupId);
    if (existing) {
      existing.items.push(item);
    } else {
      const cluster = { groupId: item.groupId, items: [item] };
      clusters.push(cluster);
      if (item.groupId !== undefined) byGroup.set(item.groupId, cluster);
    }
  }

  const scores = clusters.map(() => new Array(clusters.length).fill(0));
  for (let i = 0; i < clusters.length; i++) {
    for (let j = i + 1; j < clusters.length; j++) {
      let total = 0;
      for (const a of clusters[i].items) {
        for (const b of clusters[j].items) total += tabSimilarity(a, b, idf);
      }
      scores[i][j] = scores[j][i] = total / (clusters[i].items.length * clusters[j].items.length);
    }
  }

  const alive = new Set(clusters.keys());
  while (true) {
    let best = null;
    for (const i of alive) {
      for (const j of alive) {
        if (j <= i) continue;
        if (clusters[i].groupId !== undefined && clusters[j].groupId !== undefined) continue;
        if (scores[i][j] >= threshold && (!best || scores[i][j] > best.score)) {
          best = { i, j, score: scores[i][j] };
        }
      }
    }
    if (!best) break;

    const { i, j } = best;
    const sizeI = clusters[i].items.length;
    const sizeJ = clusters[j].items.length;
    for (const k of alive) {
      if (k === i || k === j) continue;
      scores[i][k] = scores[k][i] = (scores[i][k] * sizeI + scores[j][k] * sizeJ) / (sizeI + sizeJ);
    }
    clusters[i].items.push(...clusters[j].items);
    clusters[i].groupId ??= clusters[j].groupId;
    alive.delete(j);
  }
  return [...alive].map(index => clusters[index]);
}
