import { z } from 'zod';

const dimension = z.number().int().positive().max(4096);
const nativeAsset = z.object({
    id: z.number().int().min(0), required: z.number().int().min(0).max(1).optional(),
    title: z.object({ len: z.number().int().positive().max(1000) }).optional(),
    img: z.object({ type: z.number().int().optional(), w: dimension.optional(),
        h: dimension.optional(), wmin: dimension.optional(), hmin: dimension.optional() }).optional(),
    data: z.object({ type: z.number().int(), len: z.number().int().positive().max(1000).optional() }).optional(),
});
const nativeRequest = z.object({
    assets: z.array(nativeAsset).min(1).max(20),
    eventtrackers: z.array(z.object({ event: z.number().int(),
        methods: z.array(z.number().int()).max(10) })).max(20),
});

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;',
        '"': '&quot;', "'": '&#39;' }[c] || c));
}
export function parseNative(raw: string) {
    try {
        const parsed = JSON.parse(raw);
        const result = nativeRequest.safeParse(parsed.native || parsed);
        if (!result.success || !result.data.eventtrackers.some(t => t.event === 2 && t.methods.includes(1))) return null;
        if (new Set(result.data.assets.map(a => a.id)).size !== result.data.assets.length) return null;
        return result.data;
    } catch { return null; }
}

export function nativeMarkup(spec: NonNullable<ReturnType<typeof parseNative>>, ad: {
    title: string; description: string | null; ad_size: string;
}, image: string, click: string, impression: string): string | null {
    const [w, h] = ad.ad_size.split('x').map(Number);
    const assets: object[] = [];
    for (const asset of spec.assets) {
        let response: object | null = null;
        if (asset.title) {
            response = { id: asset.id, title: { text: Array.from(ad.title).slice(0, asset.title.len).join('') } };
        } else if (asset.img && asset.img.type === 3 && w && h &&
            (!asset.img.w || asset.img.w === w) && (!asset.img.h || asset.img.h === h) &&
            (!asset.img.wmin || asset.img.wmin <= w) && (!asset.img.hmin || asset.img.hmin <= h)) {
            response = { id: asset.id, img: { url: image, w, h } };
        } else if (asset.data?.type === 2 && ad.description) {
            response = { id: asset.id, data: { value: Array.from(ad.description).slice(0, asset.data.len || 1000).join('') } };
        }
        if (!response && asset.required) return null;
        if (response) assets.push(response);
    }
    if (!assets.length) return null;
    return JSON.stringify({ native: { ver: '1.2', assets, link: { url: click },
        eventtrackers: [{ event: 2, method: 1, url: impression }] } });
}

export function bannerMarkup(title: string, image: string, click: string, impression: string, w: number, h: number) {
    // The signed tracker is called only after 50% visibility for one continuous second.
    const tracker = JSON.stringify(impression).replace(/</g, '\\u003c');
    return `<a href="${escapeHtml(click)}" target="_blank" rel="sponsored noopener"><img src="${escapeHtml(image)}" alt="${escapeHtml(title)}" width="${w}" height="${h}"></a><script>
(function () {
    var el = document.currentScript.previousElementSibling, image = el.querySelector('img');
    var timer = null, ratio = 0, sent = false;
    if (!('IntersectionObserver' in window)) return;
    function visible() {
        return ratio >= 0.5 && document.visibilityState === 'visible' && image.complete && image.naturalWidth > 0;
    }
    function update() {
        if (timer) { clearTimeout(timer); timer = null; }
        if (sent || !visible()) return;
        timer = setTimeout(function () {
            if (!visible()) return;
            sent = true;
            observer.disconnect();
            document.removeEventListener('visibilitychange', update);
            var pixel = document.createElement('img');
            pixel.width = 1; pixel.height = 1; pixel.style.display = 'none';
            pixel.src = ${tracker}; el.appendChild(pixel);
        }, 1000);
    }
    var observer = new IntersectionObserver(function (entries) {
        ratio = entries[0].intersectionRatio; update();
    }, { threshold: [0, 0.5, 1] });
    observer.observe(el);
    image.addEventListener('load', update);
    document.addEventListener('visibilitychange', update);
})();
</script>`;
}
