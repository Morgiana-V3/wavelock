/** 所有桌面桥接动作的成功结果或可展示给用户的失败信息。 */
export type Result<T> = { success: true; data: T } | { success: false; code: string; message: string }
