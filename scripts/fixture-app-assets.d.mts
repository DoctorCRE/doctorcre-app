export function appAssetSnapshot(
  builtRoot?: string,
  sourceRoot?: string,
  cacheRoot?: string,
): Promise<Map<string, { body: Buffer; contentType: string }>>;
