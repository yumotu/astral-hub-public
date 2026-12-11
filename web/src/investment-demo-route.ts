export function isInvestmentDemo() {
  if (typeof window === 'undefined') return false;
  const query = new URLSearchParams(window.location.search);
  const demo = query.get('demo')?.replace(/`+$/, '');
  return demo === 'investment' || query.get('investmentDemo') === '1';
}
