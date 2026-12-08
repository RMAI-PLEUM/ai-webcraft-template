export function validAvatar(value: string): boolean {
  if (value.length > 180_000) return false;
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return false;
  try {
    const bytes = atob(match[2]!);
    if (bytes.length < 12 || bytes.length > 130_000) return false;
    if (match[1] === 'jpeg')
      return (
        bytes.charCodeAt(0) === 255 && bytes.charCodeAt(1) === 216 && bytes.charCodeAt(2) === 255
      );
    if (match[1] === 'png') return bytes.slice(0, 8) === '\x89PNG\r\n\x1a\n';
    return bytes.slice(0, 4) === 'RIFF' && bytes.slice(8, 12) === 'WEBP';
  } catch {
    return false;
  }
}
