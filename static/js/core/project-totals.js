// Calculate totals using catalogue- and provider-confirmed values only.
function sumKnown(items, getValue) {
  if (!items.length) return {status:'none',value:null};
  const values = items.map(getValue);
  if (!values.every((value) => Number.isFinite(value) && value >= 0)) return {status:'incomplete',value:null};
  return {status:'complete',value:values.reduce((sum,value) => sum + value,0)};
}

function hasRentalTerms(art) {
  return art?.rentEligible === true
    && Number.isFinite(art?.rental?.monthlyCAD)
    && art.rental.monthlyCAD >= 0;
}

export function isFramingQuoteExpired(quote, now = Date.now()) {
  const value = quote?.valid_until;
  if (typeof value !== 'string' || !value.trim()) return false;
  let expiry;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year,month,day] = value.split('-').map(Number);
    const valid = new Date(Date.UTC(year,month - 1,day));
    if (valid.getUTCFullYear() !== year || valid.getUTCMonth() !== month - 1 || valid.getUTCDate() !== day) return true;
    expiry = Date.UTC(year,month - 1,day + 1);
  } else {
    expiry = Date.parse(value);
  }
  return !Number.isFinite(expiry) || expiry <= now;
}

export function calculateProjectTotals(project) {
  const items = (project?.items || []).map((item) => ({...item,art:item.artworkSnapshot || {}}));
  const purchaseItems = items.filter((item) => item.mode !== 'rent_3mo');
  const rentalItems = items.filter((item) => item.mode === 'rent_3mo');
  return {
    purchase:sumKnown(purchaseItems,(item) => item.art.priceCAD),
    tradePurchase:sumKnown(purchaseItems,(item) => item.art.tradePriceCAD),
    rentalThreeMonths:sumKnown(rentalItems,(item) => hasRentalTerms(item.art) ? item.art.rental.monthlyCAD * 3 : null),
    rentalPurchaseCredit:sumKnown(rentalItems,(item) => hasRentalTerms(item.art) && Number.isFinite(item.art.rental?.purchaseCreditCAD) ? item.art.rental.purchaseCreditCAD : null),
    rentToOwnTotal:sumKnown(rentalItems,(item) => {
      const art = item.art;
      if (!hasRentalTerms(art) || !Number.isFinite(art.priceCAD) || art.priceCAD < 0 || !Number.isFinite(art.rental?.purchaseCreditCAD) || art.rental.purchaseCreditCAD < 0) return null;
      const appliedCredit = Math.min(art.priceCAD,art.rental.purchaseCreditCAD);
      return art.rental.monthlyCAD * 3 + Math.max(0,art.priceCAD - appliedCredit);
    })
  };
}

/**
 * Acquisition cost compares the selected purchase and three-month rental
 * commitments. Framing is a separate supplier cost. The complete total is
 * only marked complete when every artwork has a validated framing quote.
 */
export function calculateProjectEstimate(project, now = Date.now()) {
  const totals = calculateProjectTotals(project);
  const acquisitionParts = [totals.purchase,totals.rentalThreeMonths];
  const incomplete = acquisitionParts.some((part) => part.status === 'incomplete');
  const hasValues = acquisitionParts.some((part) => part.status === 'complete');
  const acquisition = incomplete
    ? {status:'incomplete',value:null}
    : hasValues
      ? {status:'complete',value:acquisitionParts.reduce((sum,part) => sum + (part.status === 'complete' ? part.value : 0),0)}
      : {status:'none',value:null};
  const items = Array.isArray(project?.items) ? project.items : [];
  const activeQuotes = items.map((item) => ({item,quote:item.framingQuote?.quote})).filter(({quote}) => quote && !isFramingQuoteExpired(quote,now));
  const expiredQuoteItems = items.filter((item) => item.framingQuote?.quote && isFramingQuoteExpired(item.framingQuote.quote,now));
  const quotes = activeQuotes.map(({quote}) => quote.total).filter((value) => Number.isFinite(value) && value >= 0);
  const framing = quotes.length
    ? {status:quotes.length === items.length ? 'complete' : 'partial',value:quotes.reduce((sum,value) => sum + value,0),quotedItems:quotes.length,totalItems:items.length,expiredItems:expiredQuoteItems.length}
    : {status:'none',value:null,quotedItems:0,totalItems:items.length,expiredItems:expiredQuoteItems.length};
  let projectTotal;
  if (acquisition.status === 'incomplete') projectTotal = {status:'incomplete',value:null,framingCoverage:framing.quotedItems};
  else if (acquisition.status === 'none') projectTotal = {status:'none',value:null,framingCoverage:framing.quotedItems};
  else if (framing.status === 'complete') projectTotal = {status:'complete',value:acquisition.value + framing.value,framingCoverage:framing.quotedItems};
  else if (framing.status === 'partial') projectTotal = {status:'partial',value:acquisition.value + framing.value,framingCoverage:framing.quotedItems};
  else projectTotal = {status:'acquisition_only',value:acquisition.value,framingCoverage:0};
  const budget = Number.isFinite(project?.budgetCAD) && project.budgetCAD >= 0 ? project.budgetCAD : null;
  const budgetComparison = budget === null || acquisition.status !== 'complete'
    ? {status:'unavailable',budget,variance:null}
    : {status:acquisition.value <= budget ? 'within_budget' : 'over_budget',budget,variance:budget-acquisition.value};
  const fullBudgetComparison = budget === null || projectTotal.status !== 'complete'
    ? {status:projectTotal.status === 'partial' ? 'incomplete_quotes' : 'unavailable',budget,variance:null}
    : {status:projectTotal.value <= budget ? 'within_budget' : 'over_budget',budget,variance:budget-projectTotal.value};
  return {totals,acquisition,framing,projectTotal,budgetComparison,fullBudgetComparison};
}
