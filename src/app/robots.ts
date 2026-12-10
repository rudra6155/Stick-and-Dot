import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site-url';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/portfolio/explore'],
      disallow: ['/api/', '/auth/', '/reset-password', '/portfolio/'],
    },
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
