// A stateful fake of OBS's scene requests, enough to see reconcile and the engine converge and then stay quiet.
import type { ObsItem } from '../../src/stream/plan.ts';

export function sceneModel() {
  const scenes = new Map<string, ObsItem[]>();
  const inputs = new Map<string, { kind: string; settings: any; muted?: boolean }>();
  let nextId = 1;
  const item = (scene: string, source: string, enabled: boolean) => { const l = scenes.get(scene)!; l.push({ id: nextId++, source, enabled, index: l.length, x: 0, y: 0, w: 1920, h: 1080, boundsType: 'OBS_BOUNDS_NONE', alignment: 0, cropTop: 0, cropBottom: 0, srcH: 1496 }); };
  const find = (d: any) => scenes.get(d.sceneName)!.find((x) => x.id === d.sceneItemId)!;
  const handler = (t: string, d: any): any => {
    switch (t) {
      case 'GetSceneList': return { scenes: [...scenes.keys()].map((sceneName) => ({ sceneName })) };
      case 'GetInputList': return { inputs: [...inputs].map(([inputName, v]) => ({ inputName, inputKind: v.kind })) };
      case 'GetSceneItemList': return { sceneItems: scenes.get(d.sceneName)!.map((x) => ({ sceneItemId: x.id, sourceName: x.source, sceneItemEnabled: x.enabled, sceneItemIndex: x.index, sceneItemTransform: { positionX: x.x, positionY: x.y, boundsWidth: x.w, boundsHeight: x.h, boundsType: x.boundsType, alignment: x.alignment, cropTop: x.cropTop, cropBottom: x.cropBottom, sourceHeight: x.srcH } })) };
      case 'GetInputSettings': return { inputSettings: inputs.get(d.inputName)!.settings };
      case 'CreateScene': scenes.set(d.sceneName, []); return {};
      case 'CreateInput': inputs.set(d.inputName, { kind: d.inputKind, settings: { ...d.inputSettings } }); item(d.sceneName, d.inputName, d.sceneItemEnabled); return {};
      case 'CreateSceneItem': item(d.sceneName, d.sourceName, d.sceneItemEnabled); return {};
      case 'SetInputSettings': Object.assign(inputs.get(d.inputName)!.settings, d.inputSettings); return {};
      case 'SetSceneItemEnabled': find(d).enabled = d.sceneItemEnabled; return {};
      case 'SetSceneItemTransform': { const x = find(d), r = d.sceneItemTransform; Object.assign(x, { x: r.positionX, y: r.positionY, w: r.boundsWidth, h: r.boundsHeight, boundsType: r.boundsType, alignment: r.alignment, cropTop: r.cropTop, cropBottom: r.cropBottom }); return {}; }
      case 'RemoveSceneItem': { const l = scenes.get(d.sceneName)!; l.splice(l.indexOf(find(d)), 1); l.forEach((x, i) => (x.index = i)); return {}; }
      case 'RemoveInput': inputs.delete(d.inputName); for (const l of scenes.values()) { for (let i = l.length - 1; i >= 0; i--) if (l[i].source === d.inputName) l.splice(i, 1); l.forEach((x, i) => (x.index = i)); } return {}; 
      case 'SetInputAudioMonitorType': return {};
      case 'SetInputMute': inputs.get(d.inputName)!.muted = d.inputMuted; return {};
      case 'GetInputMute': return { inputMuted: !!inputs.get(d.inputName)!.muted };
      case 'RemoveScene': scenes.delete(d.sceneName); return {};
      case 'SetSceneItemIndex': { const l = scenes.get(d.sceneName)!; const x = find(d); l.splice(l.indexOf(x), 1); l.splice(d.sceneItemIndex, 0, x); l.forEach((y, i) => (y.index = i)); return {}; }
      default: throw { code: 204, comment: 'unknown request ' + t };
    }
  };
  return { handler, scenes, inputs };
}

