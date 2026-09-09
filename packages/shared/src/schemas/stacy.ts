import { z } from 'zod';

/** Live Baileys socket as the PWA / admin API sees it. Not a second WhatsApp process. */
export const StacyConnectionStateSchema = z.enum([
  'DISCONNECTED',
  'CONNECTING',
  'CONNECTED',
  'QR_READY',
]);

export const StacyStatusSchema = z.object({
  state: StacyConnectionStateSchema,
  authDir: z.string().min(1),
  qrAvailable: z.boolean(),
  lastQrAt: z.string().nullable(),
  lastOpenAt: z.string().nullable(),
  silentForMs: z.number().nonnegative(),
});

export const StacyQrSchema = z.object({
  state: StacyConnectionStateSchema,
  dataUrl: z.string().startsWith('data:image/'),
  generatedAt: z.string().min(1),
});

export type StacyConnectionState = z.infer<typeof StacyConnectionStateSchema>;
export type StacyStatus = z.infer<typeof StacyStatusSchema>;
export type StacyQr = z.infer<typeof StacyQrSchema>;
