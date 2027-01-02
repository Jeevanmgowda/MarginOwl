const SIDE = 2400; // like the server, which would shrink it anyway

/** A photo small enough that a whole set fits into one upload. The browser also turns it upright. */
export async function shrinkPhoto(file: File): Promise<Blob> {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error(`${file.name} cannot be opened here. Save it as a JPEG and add it again.`);
  }
  const scale = Math.min(1, SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d")!;
  context.fillStyle = "white"; // see-through parts would turn black
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(`${file.name} could not be prepared.`))), "image/jpeg", 0.85),
  );
}

/** The part of a picture inside a box, whose sides are shares of the whole. */
export async function cropPhoto(photo: Blob, box: { x: number; y: number; w: number; h: number }): Promise<Blob> {
  const bitmap = await createImageBitmap(photo);
  const [x, y] = [Math.round(box.x * bitmap.width), Math.round(box.y * bitmap.height)];
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(box.w * bitmap.width));
  canvas.height = Math.max(1, Math.round(box.h * bitmap.height));
  canvas.getContext("2d")!.drawImage(bitmap, -x, -y);
  bitmap.close();
  return toBlob(canvas);
}

export const toBlob = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture could not be prepared."))), "image/jpeg", 0.9),
  );

/** An address for a picture that needs no clean-up, unlike an object URL. */
export const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The picture could not be read."));
    reader.readAsDataURL(blob);
  });
