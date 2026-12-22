import { asRecord, videoSlots } from '../adapters/comfyui/workflow';

type Graph = Record<string, Record<string, unknown>>;
type Binding = { nodeId: string; input: string };
type Range = { min: number; max: number };
export type ReferenceLimits = { images: Range; videos: Range };
type Source = { workflow: Graph; bindings?: { images?: Binding[]; maxImages?: number }; referenceLimits?: ReferenceLimits };

function encoder(graph: Graph) {
  const targets = Object.entries(graph).filter(([, node]) =>
    node.class_type === 'MiniMaxH3ReferenceToVideo' || node.class_type === 'TextEncodeQwenImage21');
  if (targets.length !== 1) return;
  const [id, node] = targets[0];
  const h3 = node.class_type === 'MiniMaxH3ReferenceToVideo';
  return { id, h3, type: String(node.class_type), fields: asRecord(node.inputs) ?? {},
    prefix: h3 ? 'ref_images.ref_image_' : 'images.image_' };
}

// New imports capture the connected server's limits. Older imports use the
// built-in contracts only for encoders with known port names and numbering.
export function referenceLimits(objectInfo: unknown, graph: Graph): ReferenceLimits | undefined {
  const target = encoder(graph);
  if (!target) return;
  const info = asRecord(objectInfo);
  const schema = asRecord(asRecord(info?.[target.type])?.input);
  function range(key: string, fallback: number): Range {
    if (!info) return { min: 0, max: fallback };
    const spec = asRecord(schema?.optional)?.[key] ?? asRecord(schema?.required)?.[key];
    if (!Array.isArray(spec) || spec[0] !== 'COMFY_AUTOGROW_V3') return { min: 0, max: 0 };
    const template = spec[1]?.template ?? spec[1];
    const max = Array.isArray(template?.names) ? template.names.length : template?.max;
    const min = template?.min ?? 0;
    if (!Number.isInteger(max) || !Number.isInteger(min) || min < 0 || max < min) return { min: 0, max: 0 };
    return { min, max };
  }
  return {
    images: target.h3 ? range('ref_images', 9) : range('images', 16),
    videos: target.h3 ? range('ref_videos', 3) : { min: 0, max: 0 },
  };
}

export function imageSlotCapacity(info: unknown, graph: Graph): number {
  return info ? referenceLimits(info, graph)?.images.max ?? 0 : 0;
}

function links(graph: Graph) {
  const uses = new Map<string, { id: string; key: string; slot: number }[]>();
  for (const [id, node] of Object.entries(graph)) {
    for (const [key, value] of Object.entries(asRecord(node.inputs) ?? {})) {
      if (!Array.isArray(value) || value.length !== 2) continue;
      const list = uses.get(value[0]) ?? [];
      list.push({ id, key, slot: value[1] });
      uses.set(value[0], list);
    }
  }
  return (id: string) => uses.get(id) ?? [];
}

export function suggestImageBindings(graph: Graph) {
  return Object.entries(graph)
    .filter(([, node]) => /LoadImage/i.test(String(node.class_type ?? ''))
      && Object.prototype.hasOwnProperty.call(asRecord(node.inputs) ?? {}, 'image'))
    .map(([nodeId]) => ({ nodeId, input: 'image' }));
}

export function imageReferenceIssue(range: Range | undefined, count: number) {
  if (!range) return;
  if (count < range.min) return 'ui.comfy.imagesMissing';
  if (count > range.max) return range.max === 0 ? 'ui.comfy.imagesUnsupported' : 'ui.comfy.imagesExceeded';
}

export function referencePlan(config: Source) {
  const graph = config.workflow;
  const target = encoder(graph);
  const limits = config.referenceLimits ?? referenceLimits(undefined, graph);
  const uses = links(graph);
  const suggested = config.bindings?.images?.length ? config.bindings.images : suggestImageBindings(graph);
  const images = suggested.length ? suggested : Object.entries(graph)
    .filter(([, n]) => n.class_type === 'LoadImage').map(([nodeId]) => ({ nodeId, input: 'image' }));
  const videos = videoSlots(graph);
  const imageKeys = target ? Object.keys(target.fields).filter(k => k.startsWith(target.prefix)) : [];
  const imageLimit = limits?.images.max ?? 0;
  // Only direct, exclusively owned LoadImage branches can be rewired. Mixed
  // layouts (guides, masks, switches) keep their original ordering and links.
  const flexibleImages = !!target && imageLimit > 0 && imageKeys.length === images.length &&
    new Set(images.map(b => b.nodeId)).size === images.length &&
    images.every(({ nodeId, input }) => {
      const consumers = uses(nodeId);
      return graph[nodeId]?.class_type === 'LoadImage' && input === 'image' && consumers.length === 1 &&
        consumers[0].id === target.id && consumers[0].slot === 0 && consumers[0].key.startsWith(target.prefix);
    });
  const required = images.reduce((min, { nodeId, input }, index) =>
    asRecord(graph[nodeId]?.inputs)?.[input] ? min : index + 1, 0);
  const imageRange = flexibleImages
    ? { min: limits!.images.min, max: Math.max(limits!.images.min, Math.min(imageLimit, config.bindings?.maxImages || imageLimit)) }
    : { min: required, max: images.length };
  const decoderIds = videos.map(({ nodeId }) => {
    const [link, other] = uses(nodeId);
    if (!link || other || link.key !== 'video' || graph[link.id]?.class_type !== 'GetVideoComponents') return;
    const consumers = uses(link.id);
    if (!consumers.some(c => c.slot === 0)) return;
    if (consumers.every(c => c.id === target?.id &&
      ((c.slot === 0 && /^ref_videos\.ref_video_\d+$/.test(c.key)) ||
       (c.slot === 1 && /^ref_video_audios\.ref_video_audio_\d+$/.test(c.key))))) return link.id;
  });
  const videoKeys = target ? Object.keys(target.fields).filter(key => /^ref_video(s|_audios)\./.test(key)) : [];
  const flexibleVideos = !!target?.h3 && !!limits?.videos.max && decoderIds.every(Boolean) &&
    videoKeys.every(k => {
      const link = target.fields[k];
      return Array.isArray(link) && decoderIds.includes(link[0]);
    });
  const videoRange = flexibleVideos ? limits!.videos :
    { min: videos.filter(slot => slot.required).length, max: videos.length };

  function resize(imageCount: number, videoCount: number) {
    const workflow = structuredClone(graph);
    let bindings = [...images];
    let nextId = Object.keys(graph).reduce((max, key) => /^\d{1,12}$/.test(key) ? Math.max(max, Number(key)) : max, 0);
    const add = (class_type: string, inputs: Record<string, unknown>) => {
      const id = String(++nextId);
      workflow[id] = { class_type, inputs };
      return id;
    };
    if (target) {
      const fields = asRecord(workflow[target.id].inputs)!;
      if (flexibleImages && imageCount !== images.length && imageCount <= imageRange.max) {
        for (const key of imageKeys) delete fields[key];
        for (const binding of images.slice(imageCount)) delete workflow[binding.nodeId];
        bindings = images.slice(0, imageCount);
        while (bindings.length < imageCount) bindings.push({ nodeId: add('LoadImage', { image: '' }), input: 'image' });
        bindings.forEach(({ nodeId }, i) => { fields[target.prefix + (target.h3 ? i : i + 1)] = [nodeId, 0]; });
      }
      if (flexibleVideos && videoCount <= videoRange.max && (videos.length !== videoCount || !videoCount)) {
        // Preserve explicitly selected server clips when no canvas clip overrides them.
        const active = videoCount ? videos.slice(0, videoCount) : videos.filter(slot => !slot.required);
        const audio = !videos.length || videoKeys.some(key => key.startsWith('ref_video_audios.'));
        for (const key of videoKeys) delete fields[key];
        videos.forEach((slot, i) => {
          if (active.includes(slot)) return;
          delete workflow[slot.nodeId];
          delete workflow[decoderIds[i]!];
        });
        for (let i = 0; i < Math.max(videoCount, active.length); i++) {
          const decoder = active[i] ? decoderIds[videos.indexOf(active[i])]! :
            add('GetVideoComponents', { video: [add('LoadVideo', { file: '' }), 0] });
          fields['ref_videos.ref_video_' + i] = [decoder, 0];
          if (audio) fields['ref_video_audios.ref_video_audio_' + i] = [decoder, 1];
        }
      }
    }
    return { workflow, bindings };
  }
  return { images: imageRange, videos: videoRange, resize };
}

export function expandImageSlots(workflow: Graph, images: readonly Binding[], capacity: number) {
  const result = referencePlan({ workflow, bindings: { images: [...images] } }).resize(Math.max(images.length, capacity), videoSlots(workflow).length);
  return { ...result, added: result.bindings.length - images.length };
}

export function pruneImageSlots(workflow: Graph, images: readonly Binding[], count: number) {
  const result = referencePlan({ workflow, bindings: { images: [...images] } }).resize(Math.max(0, Math.min(images.length, count)), videoSlots(workflow).length);
  return { ...result, removed: images.length - result.bindings.length };
}

export function referenceCounts(config: Source) {
  const { images, videos } = referencePlan(config);
  const format = (range: Range) => range.min === range.max ? String(range.max) : range.min + '–' + range.max;
  return { images: format(images), videos: format(videos) };
}
