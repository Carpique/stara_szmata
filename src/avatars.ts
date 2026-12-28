/**
 * The avatars to choose from. All but the plain body are files in public/avatars/, by Polygonal Mind, CC0: from 100Avatars
 * R1 (the penguin: R2) in github.com/ToxSam/open-source-avatars. For a new one, run `npm run miniatures`.
 */
export const AVATARS = [
  { id: 'froggy', name: 'Froggy' },
  { id: 'teddy', name: 'Teddy' },
  { id: 'skelly', name: 'Skelly' },
  { id: 'cool-banana', name: 'Cool Banana' },
  { id: 'chill-penguin', name: 'Chill Penguin' },
  { id: 'snowy', name: 'Snowy' },
  { id: 'plain', name: 'Plain body' },
] as const;
export type AvatarId = (typeof AVATARS)[number]['id'];

/** Stands out on the title page. */
export const DEFAULT_AVATAR: AvatarId = 'cool-banana';
