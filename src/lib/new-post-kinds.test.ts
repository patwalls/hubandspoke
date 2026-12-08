import { describe, expect, it } from "vitest";
import { clipIsPostMedia, editorForNewPost, NEW_POST_KINDS, takesUploadedClip } from "./new-post-kinds";

const all = { designEditor: true, clipEditor: true };
const none = { designEditor: false, clipEditor: false };

describe("editorForNewPost", () => {
  it("opens an IG post in the design editor only when its format has a template", () => {
    expect(editorForNewPost({ postType: "instagram_post", hasDesignTemplate: true, isClipPostFormat: false, flags: all })).toBe("design");
    expect(editorForNewPost({ postType: "instagram_post", hasDesignTemplate: false, isClipPostFormat: false, flags: all })).toBe("post");
  });

  it("cuts reels and Shorts in the clip editor, with or without a format", () => {
    expect(editorForNewPost({ postType: "instagram_reel", hasDesignTemplate: false, isClipPostFormat: false, flags: all })).toBe("clip");
    expect(editorForNewPost({ postType: "youtube_shorts", hasDesignTemplate: false, isClipPostFormat: false, flags: all })).toBe("clip");
  });

  it("sends X to the clip editor only for a format that posts video", () => {
    expect(editorForNewPost({ postType: "x", hasDesignTemplate: false, isClipPostFormat: true, flags: all })).toBe("clip");
    expect(editorForNewPost({ postType: "x", hasDesignTemplate: false, isClipPostFormat: false, flags: all })).toBe("post");
  });

  it("Facebook works like X and Instagram: template → design, video format → clip, else the post page", () => {
    expect(editorForNewPost({ postType: "facebook_post", hasDesignTemplate: true, isClipPostFormat: false, flags: all })).toBe("design");
    expect(editorForNewPost({ postType: "facebook_post", hasDesignTemplate: false, isClipPostFormat: true, flags: all })).toBe("clip");
    expect(editorForNewPost({ postType: "facebook_post", hasDesignTemplate: false, isClipPostFormat: false, flags: all })).toBe("post");
  });

  it("text posts open the post page, and a missing editor flag falls through to it", () => {
    expect(editorForNewPost({ postType: "linkedin", hasDesignTemplate: true, isClipPostFormat: true, flags: all })).toBe("post");
    expect(editorForNewPost({ postType: "youtube_community", hasDesignTemplate: false, isClipPostFormat: false, flags: all })).toBe("post");
    expect(editorForNewPost({ postType: "instagram_reel", hasDesignTemplate: false, isClipPostFormat: false, flags: none })).toBe("post");
    expect(editorForNewPost({ postType: "instagram_post", hasDesignTemplate: true, isClipPostFormat: false, flags: none })).toBe("post");
  });
});

describe("takesUploadedClip", () => {
  it("every kind whose platform posts video takes a finished clip; a YouTube community post can't", () => {
    const takes = Object.fromEntries(NEW_POST_KINDS.map((k) => [k.key, takesUploadedClip(k.postType)]));
    expect(takes).toEqual({
      instagram_post: true,
      instagram_reel: true,
      youtube_short: true,
      youtube_community: false,
      x_post: true,
      linkedin_post: true,
      facebook_post: true,
    });
  });

  it("a Short's clip is the item's video, not a media slide (its media rule takes no uploads)", () => {
    expect(clipIsPostMedia("youtube_shorts")).toBe(false);
    expect(clipIsPostMedia("instagram_reel")).toBe(true);
  });
});
