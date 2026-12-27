const REQUEST_STATES = new Set(['submitted','confirmed','rejected','cancelled','outcome_unknown','failed']);

function isSafeServiceUrl(value, baseUrl) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const base = new URL(baseUrl);
    const url = new URL(value, base);
    const localHttp = url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname);
    const baseLocalHttp = base.protocol === 'http:' && ['localhost','127.0.0.1'].includes(base.hostname);
    if ((url.protocol !== 'https:' && !(localHttp && baseLocalHttp)) || url.username || url.password || url.hash || url.search) return null;
    if (url.origin !== base.origin) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function galleryRequestStatus(receiptStatus, fallback = 'submitted') {
  const status = String(receiptStatus || '').toLowerCase();
  if (['confirmed','accepted','booked'].includes(status)) return 'confirmed';
  if (['rejected','declined','unavailable'].includes(status)) return 'rejected';
  if (['cancelled','canceled'].includes(status)) return 'cancelled';
  if (['pending','received','submitted','processing'].includes(status)) return 'submitted';
  return REQUEST_STATES.has(fallback) ? fallback : 'submitted';
}

export function buildGalleryRequestRecord({result,args,artwork,project = null,serviceUrl = '',providerName = '',providerId = ''}) {
  if (!result || !args || !artwork || !result.requestId) return null;
  const receipt = result.receipt && typeof result.receipt === 'object' ? result.receipt : {};
  const fallback = result.status === 'unknown' ? 'outcome_unknown' : result.status === 'failed' ? 'failed' : 'submitted';
  const status = result.status === 'succeeded'
    ? galleryRequestStatus(receipt.status,'submitted')
    : fallback;
  const safeStatusUrl = isSafeServiceUrl(receipt.status_url,serviceUrl);
  const safeCancelUrl = isSafeServiceUrl(receipt.cancel_url,serviceUrl);
  return {
    id:result.requestId,
    requestId:result.requestId,
    receiptId:typeof receipt.receipt_id === 'string' ? receipt.receipt_id.slice(0,160) : null,
    artworkId:artwork.id,
    providerId:typeof providerId === 'string' && providerId.trim() ? providerId.trim().slice(0,64) : artwork.providerId || null,
    providerName:typeof providerName === 'string' && providerName.trim() ? providerName.trim().slice(0,100) : null,
    artworkSnapshot:{id:artwork.id,title:artwork.title,artist:artwork.artist || null,medium:artwork.medium || null,dimensions:artwork.dimensions || null,imageUrl:artwork.imageUrl || null},
    mode:args.mode,
    buyerName:args.buyer_name,
    deliveryCity:args.delivery_city,
    projectId:project?.id || null,
    projectName:project?.name || null,
    proposalName:project?.alternatives?.find((item) => item.id === project.activeAlternativeId)?.name || null,
    status,
    statusUrl:safeStatusUrl,
    cancelUrl:safeCancelUrl,
    serviceOrigin: (() => { try { return new URL(serviceUrl).origin; } catch { return null; } })(),
    message:typeof result.message === 'string' ? result.message.slice(0,500) : '',
    createdAt:new Date().toISOString(),
    updatedAt:new Date().toISOString(),
    lastCheckedAt:null
  };
}

async function readServiceJson(response) {
  if (!response.ok) throw new Error(`The provider service returned ${response.status}.`);
  const data = await response.json();
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('The provider returned an invalid request response.');
  return data;
}

export async function refreshGalleryRequest(record,{fetchImpl = fetch} = {}) {
  if (!record?.statusUrl || !record?.serviceOrigin) throw new Error('The provider did not provide a status-check URL for this request.');
  const url = isSafeServiceUrl(record.statusUrl,record.serviceOrigin);
  if (!url) throw new Error('The saved status URL is not on the configured provider origin.');
  const response = await fetchImpl(url,{method:'GET',credentials:'omit',redirect:'error',headers:{Accept:'application/json'}});
  const data = await readServiceJson(response);
  if (data.receipt_id && String(data.receipt_id) !== String(record.receiptId)) throw new Error('The provider returned a different receipt ID. The saved request was not changed.');
  const status = galleryRequestStatus(data.status,'outcome_unknown');
  return {...record,status,message:typeof data.message === 'string' ? data.message.slice(0,500) : record.message,updatedAt:new Date().toISOString(),lastCheckedAt:new Date().toISOString()};
}

export async function cancelGalleryRequest(record,{fetchImpl = fetch} = {}) {
  if (!record?.cancelUrl || !record?.serviceOrigin) throw new Error('The provider did not provide a cancellation URL for this request.');
  if (!['submitted','confirmed','outcome_unknown'].includes(record.status)) throw new Error('This request is not in a cancellable state.');
  const url = isSafeServiceUrl(record.cancelUrl,record.serviceOrigin);
  if (!url) throw new Error('The saved cancellation URL is not on the configured provider origin.');
  const response = await fetchImpl(url,{method:'DELETE',credentials:'omit',redirect:'error',headers:{Accept:'application/json','Idempotency-Key':record.requestId}});
  const data = await readServiceJson(response);
  if (data.receipt_id && String(data.receipt_id) !== String(record.receiptId)) throw new Error('The provider returned a different receipt ID. The saved request was not changed.');
  const status = galleryRequestStatus(data.status,'outcome_unknown');
  if (status !== 'cancelled') throw new Error('The provider did not confirm cancellation. Check the request status before taking further action.');
  return {...record,status:'cancelled',message:typeof data.message === 'string' ? data.message.slice(0,500) : 'The provider confirmed cancellation.',updatedAt:new Date().toISOString(),lastCheckedAt:new Date().toISOString()};
}
