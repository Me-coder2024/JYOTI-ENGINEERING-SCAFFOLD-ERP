import type { NextConfig } from 'next';
const config: NextConfig = {
  poweredByHeader:false,
  async headers(){
    return [
      {source:'/:path*',headers:[
        {key:'X-Content-Type-Options',value:'nosniff'},
        {key:'X-Frame-Options',value:'SAMEORIGIN'},
        {key:'Referrer-Policy',value:'no-referrer'},
        {key:'Permissions-Policy',value:'camera=(), microphone=(), geolocation=()'},
        {key:'Content-Security-Policy',value:"base-uri 'self'; frame-ancestors 'self'; form-action 'self'"}
      ]},
      {source:'/api/:path*',headers:[{key:'Cache-Control',value:'private, no-store'}]}
    ];
  },
  outputFileTracingIncludes: { '/api/**': ['./public/branding/*.png','./db/*.sql','./manufacturing/*.sql'] }, turbopack: { root: process.cwd() }, serverExternalPackages: ['pg', 'exceljs', 'pdf-lib'] };
export default config;
