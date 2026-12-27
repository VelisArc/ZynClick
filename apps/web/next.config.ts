import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  async redirects() {
    return [
      { source: '/', destination: '/index.html', permanent: false },
      { source: '/login', destination: '/login.html', permanent: false },
      { source: '/register', destination: '/signup.html', permanent: false },
      { source: '/dashboard', destination: '/publisher-dashboard.html', permanent: false },
      { source: '/dashboard/websites', destination: '/websites.html', permanent: false },
      { source: '/dashboard/ad-units', destination: '/ad-units.html', permanent: false },
      { source: '/dashboard/campaigns', destination: '/ad-units.html', permanent: false },
      { source: '/dashboard/billing', destination: '/payments.html', permanent: false },
    ];
  },
  async rewrites() {
    return { fallback: [{ source: '/:path*', destination: '/legacy/:path*' }] };
  },
};

export default nextConfig;
