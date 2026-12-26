import { defineConfig } from 'vitepress';
import { DOCS_ORIGIN, docsCanonical } from './canonical.ts';

const description =
  'Point it at a URL. monkeytester finds the bugs, then proves you fixed them. Open-source Playwright and LLM agent.';

export default defineConfig({
  title: 'monkeytester',
  description,
  lang: 'en-US',
  cleanUrls: true,
  lastUpdated: true,
  appearance: true,
  titleTemplate: ':title · monkeytester',
  sitemap: {
    hostname: DOCS_ORIGIN,
  },
  transformHead(context) {
    const canonical = docsCanonical(context.page);
    return [
      ['link', { rel: 'canonical', href: canonical }],
      ['meta', { property: 'og:url', content: canonical }],
    ];
  },

  markdown: {
    theme: { light: 'github-light', dark: 'github-dark' },
  },

  head: [
    ['link', { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' }],
    [
      'link',
      {
        rel: 'preload',
        href: '/fonts/fraunces-normal-700-1.woff2',
        as: 'font',
        type: 'font/woff2',
        crossorigin: '',
      },
    ],
    [
      'link',
      {
        rel: 'preload',
        href: '/fonts/space-grotesk-normal-400-5.woff2',
        as: 'font',
        type: 'font/woff2',
        crossorigin: '',
      },
    ],
    [
      'link',
      {
        rel: 'preload',
        href: '/fonts/source-serif-4-normal-400-4.woff2',
        as: 'font',
        type: 'font/woff2',
        crossorigin: '',
      },
    ],
    ['meta', { name: 'theme-color', content: '#FBF7F0' }],
    [
      'meta',
      {
        name: 'keywords',
        content:
          'monkeytest, monkeytester, autonomous monkey testing, exploratory testing, Playwright, LLM, bug finding, OpenAI, Gemini, open source',
      },
    ],
    ['meta', { property: 'og:site_name', content: 'monkeytester' }],
    ['meta', { property: 'og:title', content: 'Bugs your tests didn’t think to look for.' }],
    ['meta', { property: 'og:description', content: description }],
    ['meta', { property: 'og:image', content: 'https://docs.monkeytest.ai/og.png' }],
    ['meta', { property: 'og:image:width', content: '1280' }],
    ['meta', { property: 'og:image:height', content: '640' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:title', content: 'Bugs your tests didn’t think to look for.' }],
    ['meta', { name: 'twitter:description', content: description }],
    ['meta', { name: 'twitter:image', content: 'https://docs.monkeytest.ai/og.png' }],
  ],

  themeConfig: {
    logo: '/favicon.svg',
    siteTitle: 'monkeytester',

    nav: [
      { text: 'Get started', link: '/getting-started/quick-start' },
      { text: 'Guides', link: '/guides/how-is-this-different', activeMatch: '/guides/' },
      { text: 'Reference', link: '/reference/cli', activeMatch: '/reference/' },
      { text: 'Benchmarks', link: '/benchmarks' },
      { text: 'Home', link: 'https://monkeytest.ai' },
      { text: 'Cloud', link: 'https://app.monkeytest.ai' },
      { text: 'GitHub', link: 'https://github.com/monkeytestai/monkeytester' },
    ],

    sidebar: [
      {
        text: 'Getting started',
        items: [
          { text: 'Introduction', link: '/getting-started/introduction' },
          { text: 'Quick start', link: '/getting-started/quick-start' },
          { text: 'Installation', link: '/getting-started/installation' },
          { text: 'Your first run', link: '/getting-started/first-run' },
          { text: 'Reading the report', link: '/getting-started/reading-the-report' },
        ],
      },
      {
        text: 'Results',
        items: [
          { text: 'Benchmarks', link: '/benchmarks' },
        ],
      },
      {
        text: 'Guides',
        items: [
          { text: 'How is this different?', link: '/guides/how-is-this-different' },
          { text: 'CI', link: '/guides/ci' },
          { text: 'GitHub Action', link: '/guides/github-action' },
          { text: 'MCP server', link: '/guides/mcp' },
          { text: 'Rerun and diff', link: '/guides/rerun-and-diff' },
          { text: 'Auth and login-only sites', link: '/guides/auth' },
          { text: 'Sign-up testing', link: '/guides/signup' },
          { text: 'LLM providers', link: '/guides/llm-providers' },
          { text: 'Cost and depth', link: '/guides/cost-and-depth' },
          { text: 'Docker', link: '/guides/docker' },
          { text: 'How it works', link: '/guides/how-it-works' },
          { text: 'Recipes', link: '/guides/recipes' },
          { text: 'Live events', link: '/guides/live-events' },
          { text: 'Prompt caching', link: '/guides/prompt-caching' },
          { text: 'Triager', link: '/guides/triager' },
          { text: 'License', link: '/guides/license' },
          { text: 'Publishing docs', link: '/guides/publishing-docs' },
        ],
      },
      {
        text: 'Reference',
        items: [
          { text: 'CLI', link: '/reference/cli' },
          { text: 'Config', link: '/reference/config' },
          { text: 'Programmatic API', link: '/reference/api' },
          { text: 'Auth provider contract', link: '/reference/auth-contract' },
          { text: 'Report', link: '/reference/report' },
          { text: 'Events', link: '/reference/events' },
        ],
      },
      {
        text: 'Help',
        items: [
          { text: 'FAQ and troubleshooting', link: '/troubleshooting' },
          { text: 'Changelog', link: '/changelog' },
        ],
      },
    ],

    socialLinks: [
      { icon: 'github', link: 'https://github.com/monkeytestai/monkeytester' },
    ],

    footer: {
      message: 'Apache-2.0',
      copyright: 'Copyright © MonkeyTest contributors',
    },

    search: { provider: 'local' },

    outline: { level: [2, 3] },

    editLink: {
      pattern: 'https://github.com/monkeytestai/monkeytester/edit/main/docs/:path',
      text: 'Edit this page',
    },

    lastUpdated: { text: 'Updated' },

    docFooter: {
      prev: 'Previous',
      next: 'Next',
    },
  },
});
