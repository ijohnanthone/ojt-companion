import { ImageSourcePropType } from 'react-native';
import { AvatarMood } from './outboxSync';

export type ChibiCharacter = 'boy' | 'girl';
export type ChibiPose = AvatarMood | 'send' | 'catch' | 'giggle';

export const MOOD_LIST: { key: AvatarMood; label: string; emoji: string }[] = [
  { key: 'happy', label: 'Happy', emoji: '✨' },
  { key: 'miss', label: 'Miss you', emoji: '♡' },
  { key: 'tired', label: 'Tired', emoji: '💤' },
  { key: 'sad', label: 'Sad', emoji: '💧' },
  { key: 'upset', label: 'Upset', emoji: '😤' },
  { key: 'angry', label: 'Angry', emoji: '💢' },
  { key: 'funny', label: 'Funny', emoji: '😂' },
];

export const MOOD_META: Record<AvatarMood, { label: string; emoji: string }> = {
  happy: { label: 'Happy', emoji: '✨' },
  miss: { label: 'Miss you', emoji: '♡' },
  tired: { label: 'Tired', emoji: '💤' },
  sad: { label: 'Sad', emoji: '💧' },
  upset: { label: 'Upset', emoji: '😤' },
  angry: { label: 'Angry', emoji: '💢' },
  funny: { label: 'Funny', emoji: '😂' },
};

const BOY_SPRITES: Record<ChibiPose, ImageSourcePropType> = {
  happy: require('../assets/chibi/boy_happy.png'),
  miss: require('../assets/chibi/boy_miss.png'),
  tired: require('../assets/chibi/boy_tired.png'),
  sad: require('../assets/chibi/boy_sad.png'),
  upset: require('../assets/chibi/boy_upset.png'),
  angry: require('../assets/chibi/boy_angry.png'),
  funny: require('../assets/chibi/boy_funny.png'),
  send: require('../assets/chibi/boy_send.png'),
  catch: require('../assets/chibi/boy_catch.png'),
  giggle: require('../assets/chibi/boy_giggle.png'),
};

const GIRL_SPRITES: Record<ChibiPose, ImageSourcePropType> = {
  happy: require('../assets/chibi/girl_happy.png'),
  miss: require('../assets/chibi/girl_miss.png'),
  tired: require('../assets/chibi/girl_tired.png'),
  sad: require('../assets/chibi/girl_sad.png'),
  upset: require('../assets/chibi/girl_upset.png'),
  angry: require('../assets/chibi/girl_angry.png'),
  funny: require('../assets/chibi/girl_funny.png'),
  send: require('../assets/chibi/girl_send.png'),
  catch: require('../assets/chibi/girl_catch.png'),
  giggle: require('../assets/chibi/girl_giggle.png'),
};

export function getChibiSprite(
  character: ChibiCharacter,
  pose: ChibiPose
): ImageSourcePropType {
  return character === 'boy' ? BOY_SPRITES[pose] : GIRL_SPRITES[pose];
}
