import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site-url';

const CLASSES = ['Stocks', 'Crypto', 'Funds', 'REIT', 'Commodity', 'Bond', 'Forex', 'Index'];

/** Public pages only; signed-in areas are not indexed. */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  return [
    { url: `${base}/`, changeFrequency: 'daily', priority: 1 },
    { url: `${base}/portfolio/explore`, changeFrequency: 'daily', priority: 0.8 },
    ...CLASSES.map(c => ({ url: `${base}/portfolio/explore/${c}`, changeFrequency: 'daily' as const, priority: 0.6 })),
    { url: `${base}/login`, changeFrequency: 'yearly', priority: 0.2 },
  ];
}
