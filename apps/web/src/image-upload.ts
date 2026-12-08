import { nextAdminRequest } from './next-admin-api';
import { uploadGrantedObject, type UploadSessionGrant } from './lesson-upload';

/** Resize to WebP (max 1600px) in the browser before upload. */
export async function prepareImage(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('เลือกไฟล์ JPEG, PNG หรือ WebP เท่านั้น');
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error('รูปภาพต้องมีขนาดไม่เกิน 8 MB');
  }
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > 36_000_000) {
      throw new Error('รูปภาพมีความละเอียดสูงเกินไป กรุณาใช้รูปที่เล็กกว่า');
    }
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('เบราว์เซอร์นี้ยังไม่สามารถเตรียมรูปภาพได้');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/webp', 0.78);
    if (!dataUrl.startsWith('data:image/webp;base64,') || dataUrl.length > 1_300_000) {
      throw new Error('รูปภาพใหญ่เกินพื้นที่ตัวอย่าง กรุณาเลือกรูปอื่น');
    }
    return dataUrl;
  } finally {
    bitmap.close();
  }
}

export async function uploadImageMedia(
  dataUrl: string,
  displayName: string,
  originalFilename: string,
): Promise<string> {
  const image = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(image);
  const metadata = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  const created = await nextAdminRequest<{
    mediaId: string;
    versionId: string;
    objects: { id: string; purpose: string }[];
  }>('/api/admin/media', 'POST', {
    mediaType: 'IMAGE',
    displayName,
    contentType: 'image/webp',
    originalFilename,
  });
  const object = created.objects.find((o) => o.purpose === 'DELIVERY');
  if (!object) throw new Error('ระบบไม่ได้เตรียมพื้นที่รูปภาพ');
  const upload = await nextAdminRequest<UploadSessionGrant>(
    `/api/admin/media/objects/${object.id}/uploads`,
    'POST',
    {
      expectedSizeBytes: image.size,
      uploadType: 'DIRECT',
    },
  );
  await uploadGrantedObject(upload, image, metadata, AbortSignal.timeout(60000), () => undefined);
  await nextAdminRequest(
    `/api/admin/media/${created.mediaId}/versions/${created.versionId}/activate`,
    'POST',
    {
      reason: `ผู้ดูแลเลือก${displayName}และตรวจภาพก่อนบันทึก`,
      typedConfirmation: 'ACTIVATE MEDIA VERSION',
    },
  );
  return created.mediaId;
}
