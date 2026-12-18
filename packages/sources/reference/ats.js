// Company job boards (Greenhouse, Ashby, Lever, Workable, SmartRecruiters).
// The same parsers read the snapshot files and the live public APIs.
import { fetchJson } from '../http.js';

const META = (job, name) => job.metadata?.find((m) => String(m.name).toLowerCase() === name)?.value;

export const PROVIDERS = {
  gh: {
    name: 'greenhouse',
    url: (slug) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`,
    parse(data, c) {
      return (data.jobs || []).map((j) => ({
        source: 'greenhouse', kind: 'ats', extId: j.id, company: c.name || j.company_name, title: j.title,
        url: j.absolute_url, location: j.location?.name, department: j.departments?.[0]?.name,
        extraLocations: (j.offices || []).map((o) => o.location || o.name).filter((x) => x && x !== j.location?.name).slice(0, 5),
        description: j.content, html: true, published: j.first_published || j.updated_at,
        workplaceRaw: META(j, 'location type') || META(j, 'workplace type') || META(j, 'remote'),
        employmentRaw: META(j, 'employment type') || META(j, 'employment'),
      }));
    },
  },
  ash: {
    name: 'ashby',
    url: (slug) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`,
    parse(data, c) {
      return (data.jobs || []).filter((j) => j.isListed !== false).map((j) => {
        const comp = j.compensation || {};
        const country = j.address?.postalAddress?.addressCountry;
        return {
          source: 'ashby', kind: 'ats', extId: j.id, company: c.name, title: j.title, url: j.jobUrl,
          location: j.location, extraLocations: (j.secondaryLocations || []).map((l) => l.location).filter(Boolean).slice(0, 6),
          department: j.department || j.team, description: j.descriptionPlain || j.descriptionHtml, html: !j.descriptionPlain,
          published: j.publishedAt, workplaceRaw: j.workplaceType, remote: j.isRemote, employmentRaw: j.employmentType,
          payText: comp.scrapeableCompensationSalarySummary || comp.compensationTierSummary || null,
          structured: { countries: country ? [country] : [] },
        };
      });
    },
  },
  lev: {
    name: 'lever',
    url: (slug) => `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`,
    parse(data, c) {
      return (Array.isArray(data) ? data : []).map((j) => {
        const lists = (j.lists || []).map((l) => `<h3>${l.text}</h3><ul>${l.content}</ul>`).join('');
        const sr = j.salaryRange;
        return {
          source: 'lever', kind: 'ats', extId: j.id, company: c.name, title: j.text, url: j.hostedUrl,
          location: j.categories?.location, extraLocations: (j.categories?.allLocations || []).filter((l) => l !== j.categories?.location).slice(0, 6),
          department: j.categories?.team || j.categories?.department,
          description: `${j.description || ''}${lists}${j.additional || ''}`, html: true,
          published: j.createdAt, workplaceRaw: j.workplaceType, employmentRaw: j.categories?.commitment,
          structured: { countries: j.country ? [j.country] : [] },
          structuredPay: sr ? { min: sr.min, max: sr.max, currency: sr.currency, period: sr.interval } : null,
        };
      });
    },
  },
  wk: {
    name: 'workable',
    url: (slug) => `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(slug)}?details=true`,
    parse(data, c) {
      return (data.jobs || []).map((j) => {
        const locs = (j.locations || []).map((l) => [l.city, l.region, l.country].filter(Boolean).join(', ')).filter(Boolean);
        return {
          source: 'workable', kind: 'ats', extId: j.shortcode, company: c.name || data.name, title: j.title,
          url: j.url || j.shortlink, location: locs[0] || [j.city, j.state, j.country].filter(Boolean).join(', '),
          extraLocations: locs.slice(1, 6), department: j.department, description: j.description, html: true,
          published: j.published_on || j.created_at, workplaceRaw: j.telecommuting ? 'remote' : '',
          employmentRaw: j.employment_type, seniorityHint: j.experience,
          structured: { countries: (j.locations || []).map((l) => l.country).filter(Boolean) },
        };
      });
    },
  },
  rc: {
    name: 'recruitee',
    url: (slug) => `https://${encodeURIComponent(slug)}.recruitee.com/api/offers/`,
    parse(data, c) {
      return (data.offers || []).filter((j) => j.status !== 'closed').map((j) => {
        const sal = j.salary || {};
        return {
          source: 'recruitee', kind: 'ats', extId: j.id, company: c.name || j.company_name, title: j.title,
          url: j.careers_url || j.careers_apply_url, location: j.location || [j.city, j.country].filter(Boolean).join(', '),
          extraLocations: (j.locations || []).map((l) => [l.city, l.country].filter(Boolean).join(', ')).filter(Boolean).slice(0, 6),
          department: j.department, description: `${j.description || ''}${j.requirements || ''}`, html: true,
          published: j.published_at || j.created_at,
          workplaceRaw: j.remote ? 'remote' : (j.hybrid ? 'hybrid' : (j.on_site ? 'onsite' : '')),
          employmentRaw: j.employment_type_code, seniorityHint: j.experience_code,
          structured: { countries: [j.country, ...(j.locations || []).map((l) => l.country)].filter(Boolean) },
          structuredPay: sal.min || sal.max ? { min: sal.min, max: sal.max, currency: sal.currency, period: sal.period } : null,
        };
      });
    },
  },
  sr: {
    name: 'smartrecruiters',
    url: (slug, offset = 0) => `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings?limit=100&offset=${offset}`,
    parse(pages, c) {
      const list = (Array.isArray(pages) ? pages : [pages]).flatMap((p) => p.content || []);
      return list.map((j) => {
        const l = j.location || {};
        return {
          source: 'smartrecruiters', kind: 'ats', extId: j.id, company: c.name || j.company?.name, title: j.name,
          url: `https://jobs.smartrecruiters.com/${c.slug}/${j.id}`,
          location: [l.city, l.region, l.country?.toUpperCase()].filter(Boolean).join(', ') + (l.remote ? ' (Remote)' : ''),
          department: j.department?.label, description: '', published: j.releasedDate,
          workplaceRaw: l.remote ? 'remote' : (l.hybrid ? 'hybrid' : ''), employmentRaw: j.typeOfEmployment?.label,
          seniorityHint: j.experienceLevel?.label,
          structured: { countries: l.country ? [l.country.toUpperCase() === 'PK' ? 'Pakistan' : l.country] : [] },
        };
      });
    },
  },
};

/** Fetch one company's whole board live. Returns normalized jobs. */
export async function fetchBoard(c) {
  const p = PROVIDERS[c.provider];
  if (!p) throw new Error(`unknown provider ${c.provider}`);
  if (c.provider === 'sr') {
    const pages = [];
    for (let offset = 0; offset < 2000; offset += 100) {
      const page = await fetchJson(p.url(c.slug, offset));
      pages.push(page);
      if (!page.content?.length || offset + 100 >= (page.totalFound || 0)) break;
    }
    return p.parse(pages, c);
  }
  return p.parse(await fetchJson(p.url(c.slug)), c);
}
