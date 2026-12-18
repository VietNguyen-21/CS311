import type { ProfileDetails } from "./presets.ts";

// Keep these in sync with the API limits in core/models.py.
export const PROFILE_TOPIC_LIMIT = 30;
export const PROFILE_TOPIC_LENGTH = 100;
export const PROFILE_SOURCE_LIMIT = 50;
export const PROFILE_LANGUAGE_LIMIT = 50;

export const INTEREST_LIMIT_MESSAGE = `Chỉ được giữ tối đa ${PROFILE_TOPIC_LIMIT} chủ đề quan tâm. Hãy gỡ bớt chủ đề.`;
export const EXCLUDE_LIMIT_MESSAGE = `Chỉ được giữ tối đa ${PROFILE_TOPIC_LIMIT} chủ đề loại trừ. Hãy gỡ bớt chủ đề.`;
export const SOURCE_LIMIT_MESSAGE = `Chỉ được giữ tối đa ${PROFILE_SOURCE_LIMIT} mã nguồn. Hãy bỏ chọn bớt nguồn.`;
const LIVE_CONTENT_KINDS = new Set<string>(["full_text", "abstract", "feed_summary", "release_notes"]);

export function profileListIssue({ interests, excludes, filters }: Pick<ProfileDetails, "interests" | "excludes" | "filters">): string | null {
  if (interests.length === 0) return "Cần chọn ít nhất 1 chủ đề quan tâm để lưu hồ sơ.";
  if (interests.length > PROFILE_TOPIC_LIMIT) return INTEREST_LIMIT_MESSAGE;
  if (excludes.length > PROFILE_TOPIC_LIMIT) return EXCLUDE_LIMIT_MESSAGE;
  if ([...interests, ...excludes].some((topic) => {
    const length = Array.from(topic).length;
    return length === 0 || length > PROFILE_TOPIC_LENGTH;
  })) {
    return `Hãy gỡ chủ đề trống hoặc dài hơn ${PROFILE_TOPIC_LENGTH} ký tự.`;
  }
  if ((filters?.source_ids.length ?? 0) > PROFILE_SOURCE_LIMIT) return SOURCE_LIMIT_MESSAGE;
  if ((filters?.languages.length ?? 0) > PROFILE_LANGUAGE_LIMIT) {
    return `Chỉ được giữ tối đa ${PROFILE_LANGUAGE_LIMIT} ngôn ngữ. Hãy gỡ bớt ngôn ngữ.`;
  }
  if (filters?.content_kinds.some((kind) => !LIVE_CONTENT_KINDS.has(kind))) {
    return "Hãy gỡ loại nội dung không được hỗ trợ.";
  }
  return null;
}

export function profileRepairNotice(issue: string): string {
  return `Hồ sơ cần chỉnh sửa. ${issue}`;
}
