import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  // A self-contained server for the Docker image (see Dockerfile).
  output: 'standalone',
  // This app has its own lockfile; don't treat the repository root as the workspace.
  turbopack: { root: import.meta.dirname },
  outputFileTracingRoot: import.meta.dirname,
};

export default withMDX(config);
