/**
 * Ask the post page's clip chip to open the clip editor — from elsewhere on
 * the page, e.g. a comment's "Use this title" (titles-learn M2), which saves
 * the new title and then wants the editor up to re-export. The chip
 * (`ClipRenderStatusPill`) owns the editor dialog and its gates.
 */
export const OPEN_CLIP_EDITOR_EVENT = "hs:open-clip-editor";

export interface OpenClipEditorDetail {
  productionItemId: string;
}

export function requestOpenClipEditor(productionItemId: string): void {
  window.dispatchEvent(new CustomEvent<OpenClipEditorDetail>(OPEN_CLIP_EDITOR_EVENT, { detail: { productionItemId } }));
}
