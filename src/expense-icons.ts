// For each field, the first matching rule wins. Specific travel and fuel
// terms come before broader transport terms. Category is checked before title.
const keywords = [
  ['travel', /(?:^| )(?:flights?|airfare|airlines?|plane|travel)(?= |$)/],
  ['fuel', /(?:^| )(?:fuel|gas|gasoline|petrol|diesel)(?= |$)/],
  ['transport', /(?:^| )(?:transport(?:ation)?|transit|taxi|cabs?|uber|lyft|train|rail|bus|metro|autos?|rickshaws?|parking|tolls?)(?= |$)/],
  ['lodging', /(?:^| )(?:lodging|accommodations?|hotels?|motels?|hostels?|rooms?|airbnb|stay)(?= |$)/],
  ['utilities', /(?:^| )(?:utilities|utility|electricity|internet|broadband|wi fi|wifi|water bill|phone bill|recharge)(?= |$)/],
  ['home', /(?:^| )(?:home|houses?|housing|rent|mortgage|furniture)(?= |$)/],
  ['food', /(?:^| )(?:food|dining|meals?|grocer(?:y|ies)|restaurants?|cafe|coffee|chai|breakfast|lunch|dinner|snacks?|drinks?|takeout|pizza|supermarket)(?= |$)/],
  ['accessories', /(?:^| )(?:accessor(?:y|ies)|jewel(?:ry|lery)|watch(?:es)?|handbags?|sunglasses)(?= |$)/],
  ['clothes', /(?:^| )(?:clothes|clothing|apparel|shoes?|jackets?|shirts?|jeans)(?= |$)/],
  ['health', /(?:^| )(?:health(?:care)?|pharmacy|medicine|medical|dentist|dental|clinic|hospital|doctor)(?= |$)/],
  ['entertainment', /(?:^| )(?:entertainment|movies?|cinema|concerts?|theater|theatre|netflix)(?= |$)/],
  ['education', /(?:^| )(?:education|school|tuition|courses?|textbooks?)(?= |$)/],
  ['gifts', /(?:^| )(?:gifts?|presents?|donations?)(?= |$)/],
  ['sports', /(?:^| )(?:sports?|gym|fitness|tennis|football|soccer|cricket|basketball|yoga)(?= |$)/]
] as const;

function matchIcon(text: string) {
  const normalized = text.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ');
  return keywords.find(([, pattern]) => pattern.test(normalized))?.[0];
}

export function expenseIcon(category: string, title: string) {
  return matchIcon(category) ?? matchIcon(title) ?? 'receipt';
}

// Original 24px line icons, using the existing expense tile and current text color.
const expenseIconPaths: Record<ReturnType<typeof expenseIcon>, string> = {
  travel: 'M3 13l8-2V5a1 1 0 0 1 2 0v6l8 2v2l-8-1v4l2 1v1l-3-1-3 1v-1l2-1v-4l-8 1z',
  fuel: 'M4 21V5h10v16M2 21h14M4 11h10m0 3h2v3a2 2 0 0 0 4 0V9l-3-3',
  transport: 'M6 17h12a2 2 0 0 0 2-2V8a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v7a2 2 0 0 0 2 2zM4 10h16M8 14h1m6 0h1M7 17l-2 3m12-3 2 3',
  lodging: 'M3 6v13m0-3h18v3m0-3v-4a2 2 0 0 0-2-2h-8v6m-8-5h5v5',
  utilities: 'M13 2 5 14h6l-1 8 9-12h-6z',
  home: 'M3 11l9-8 9 8M5 10v10h14V10m-9 10v-6h4v6',
  food: 'M5 3v5a3 3 0 0 0 6 0V3M8 3v18m11 0V3c-3 2-4 5-4 10h4',
  accessories: 'M5 5h14l3 5-10 11L2 10zM2 10h20M9 5l-2 5 5 11 5-11-2-5',
  clothes: 'm8 4-5 3 2 5 3-1v9h8v-9l3 1 2-5-5-3a4 4 0 0 1-8 0z',
  health: 'M9 4h6v5h5v6h-5v5H9v-5H4V9h5z',
  entertainment: 'M4 4h16v16H4zM4 9h4m-4 6h4m8-6h4m-4 6h4M8 4v16m8-16v16',
  education: 'M12 6c-3-2-6-2-9-2v15c3 0 6 0 9 2 3-2 6-2 9-2V4c-3 0-6 0-9 2zm0 0v15',
  gifts: 'M4 11v9h16v-9M3 7h18v4H3zm9 0v13m0-13c-2 0-5 0-5-2a2 2 0 0 1 2-2c2 0 3 4 3 4s1-4 3-4a2 2 0 0 1 2 2c0 2-3 2-5 2z',
  sports: 'M3 9v6m3-8v10m0-5h12m0-5v10m3-8v6',
  receipt: 'M5 3l2 1 2-1 3 1 3-1 2 1 2-1v18l-2-1-2 1-3-1-3 1-2-1-2 1zm4 5h6m-6 4h6m-6 4h4'
};

const actionIconPaths = {
  groups: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM8 13h8',
  activity: 'M3 12h4l3-7 4 14 3-7h4',
  account: 'M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0zM4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2',
  back: 'M19 12H5m6-6-6 6 6 6',
  forward: 'M5 12h14m-6-6 6 6-6 6',
  balances: 'M4 7h16M8 7v13m8-13v13M4 20h16M12 4v3',
  settle: 'M4 8h15m-4-4 4 4-4 4m5 4H5m4-4-4 4 4 4',
  totals: 'M4 20h16M7 16v-5m5 5V5m5 11V8',
  add: 'M12 5v14M5 12h14'
};

const iconPaths = { ...expenseIconPaths, ...actionIconPaths };

export function icon(symbol: keyof typeof iconPaths) {
  const path = iconPaths[symbol];
  return `<svg class="line-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${path}"/></svg>`;
}
