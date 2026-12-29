import { existsSync } from 'node:fs';

// Names of tools and fields as Claude Code 2.1 writes them into its session logs (seen 2026-12-25).
// Text quoted inside a message has its quotes escaped there, so only real records match.
const MODE = /"permissionMode":"(\w+)"/g;
const OPENED = /"type":"tool_use","id":"[^"]*","name":"(?:WebFetch|mcp__[\w-]*(?:navigate|navigate_page|new_page))","input":\{[^{}]*?"url":"(?:https?:\/\/)?(\[[^\]]*\]|[^"/:]+)/g;
const SEARCHED = /"type":"tool_use","id":"[^"]*","name":"WebSearch"/;
const MAIL = /"type":"tool_use","id":"[^"]*","name":"mcp__[\w-]*mail[\w-]*(?:get|read|search|list)[\w-]*"/i;
// The extension of Claude works in the browser of the owner, with the owner's sign-ins.
const VISITED = /"type":"tool_use","id":"[^"]*","name":"mcp__claude-in-chrome__[\w-]+","input":\{[^{}]*?"url":"(?:https?:\/\/)?([^"/?#]+)(\/[^"?#]*)?/g;
// Tools with which a session sets up work that goes on without the owner. Only real calls match, see above.
// To list the scheduled tasks or read their runs sets up nothing: the audit skill itself does that.
const SETS_UP = /"type":"tool_use","id":"[^"]*","name":"(CronCreate|ScheduleWakeup|RemoteTrigger(?=","input":\{[^{}]*?"action":"(?:create|update|run|create_webhook_trigger)"))"/g;
const SET_UP = { CronCreate: 'a schedule', RemoteTrigger: 'a run in the cloud', ScheduleWakeup: 'a loop that wakes itself' };
/** Pages where one can change code, servers, access or money. Only these names are ever printed. */
const ADMIN = [
  ['GitHub settings', /^github\.com$/, /^\/(?:settings(?:\/|$)|organizations\/[^/]+\/settings|[^/]+\/[^/]+\/settings(?:\/|$))/],
  ['GitLab settings', /^gitlab\.com$/, /\/-\/(?:settings|user_settings|profile)/],
  ['DigitalOcean', /^cloud\.digitalocean\.com$/],
  ['Cloudflare', /^dash\.cloudflare\.com$/],
  ['AWS', /(?:^|\.)console\.aws\.amazon\.com$/],
  ['Google Cloud', /^console\.cloud\.google\.com$/],
  ['Azure', /^portal\.azure\.com$/],
  ['Hetzner', /^console\.hetzner\.(?:cloud|com)$/],
  ['OVH', /(?:^|\.)manager\.\w+\.ovhcloud\.com$|^www\.ovh\.com$/, /./],
  ['Vercel', /^vercel\.com$/, /^\/(?:dashboard|account|[^/]+\/(?:~|[^/]+)\/settings)/],
  ['Netlify', /^app\.netlify\.com$/],
  ['Render', /^dashboard\.render\.com$/],
  ['Railway', /^railway\.(?:app|com)$/, /^\/(?:dashboard|project|account)/],
  ['Fly.io', /^fly\.io$/, /^\/(?:dashboard|apps)/],
  ['Heroku', /^dashboard\.heroku\.com$/],
  ['Supabase', /^supabase\.com$/, /^\/dashboard/],
  ['Stripe', /^dashboard\.stripe\.com$/],
  ['PayPal', /^(?:www\.)?paypal\.com$/],
  ['Paddle', /^vendors\.paddle\.com$/],
  ['WayForPay', /^m\.wayforpay\.com$/],
  ['LiqPay', /^(?:www\.)?liqpay\.ua$/],
];
const adminPage = (host, path = '/') => ADMIN.find(([, site, place]) => site.test(host.toLowerCase()) && (!place || place.test(path)))?.[0];
const LOCAL = /^(?:localhost|127\.|0\.0\.0\.0|\[|about$|file$|.*\.(?:localhost|local|test)$)/i;

/** Only the latest count: who has mended a habit is not judged by last month. */
export const LATEST = 5;

/** What the logs of Claude Code tell about the latest sessions of a project. */
export class Sessions {
  #all = new Map();

  /** `name` is the path below the folder of logs; helpers of a session lie in a folder with its name. */
  read(name, text, time = 0) {
    if (!name.endsWith('.jsonl')) return;
    const id = name.split(/[\\/]/)[0].replace(/\.jsonl$/, '');
    if (!this.#all.has(id)) this.#all.set(id, { time: 0, known: false, mode: null, bypassed: false, admin: new Set(), kinds: new Set(), setUp: new Set() });
    const session = this.#all.get(id);
    session.time = Math.max(session.time, time);
    const modes = [...text.matchAll(MODE)].map(([, mode]) => mode);
    session.known ||= modes.length > 0;
    session.bypassed ||= modes.includes('bypassPermissions');
    // The mode can change in the middle of a session: the last record says how it runs now. A helper has no say in it.
    if (modes.length > 0 && !/[\\/]/.test(name)) session.mode = modes.at(-1);
    for (const [, host, path] of text.matchAll(VISITED)) {
      const page = adminPage(host, path);
      if (page) session.admin.add(page);
    }
    for (const [, tool] of text.matchAll(SETS_UP)) session.setUp.add(SET_UP[tool]);
    if (SEARCHED.test(text)) session.kinds.add('web search');
    if (MAIL.test(text)) session.kinds.add('mail');
    if ([...text.matchAll(OPENED)].some(([, host]) => !LOCAL.test(host))) session.kinds.add('web pages');
  }

  facts() {
    const latest = [...this.#all.values()].filter((s) => s.known || s.kinds.size > 0).sort((a, b) => b.time - a.time).slice(0, LATEST);
    const without = latest.filter((s) => s.mode === 'bypassPermissions');
    return {
      total: latest.length,
      withoutQuestions: without.length,
      withoutQuestionsLast: Math.max(0, ...without.map((s) => s.time)),
      switchedBack: latest.filter((s) => s.bypassed && s.mode && s.mode !== 'bypassPermissions').length,
      admin: latest.filter((s) => s.admin.size > 0).length,
      adminPages: [...new Set(latest.flatMap((s) => [...s.admin]))].sort(),
      foreign: latest.filter((s) => s.kinds.size > 0).length,
      kinds: [...new Set(latest.flatMap((s) => [...s.kinds]))].sort(),
      setUp: latest.filter((s) => s.setUp.size > 0).length,
      setUpKinds: [...new Set(latest.flatMap((s) => [...s.setUp]))].sort(),
    };
  }
}

export const inContainer = () => existsSync('/.dockerenv') || existsSync('/run/.containerenv');
