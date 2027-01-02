const PATHS = {
  plus: 'M7 2v10M2 7h10',
  pin: 'M5 2h4l-.5 4 2 2.5h-7L5.5 6zM7 8.5V13',
  x: 'M3.5 3.5l7 7M10.5 3.5l-7 7',
  tick: 'M2.5 7.5l3 3 6-7',
  dots: 'M3 7h.01M7 7h.01M11 7h.01',
  up: 'M3.5 8.5L7 5l3.5 3.5',
  gear: 'M2 4h5.2M10.3 4H12M2 10h1.7M6.8 10H12M8.8 5.6a1.6 1.6 0 100-3.2 1.6 1.6 0 000 3.2zM5.2 11.6a1.6 1.6 0 100-3.2 1.6 1.6 0 000 3.2z',
  down: 'M3.5 5.5L7 9l3.5-3.5',
  right: 'M5.5 3.5L9 7l-3.5 3.5',
  search: 'M6 10a4 4 0 100-8 4 4 0 000 8zM9 9l3 3',
  min: 'M3 10h8',
  max: 'M3 3h8v8H3z',
  restore: 'M3 5h6v6H3zM5 5V3h6v6H9',
  sidebar: 'M2 2.5h10v9H2zM5.5 2.5v9',
  folder: 'M1.8 4.1c0-.6.4-1 1-1h2.8l1.4 1.6h4.2c.6 0 1 .4 1 1v4.4c0 .6-.4 1-1 1H2.8c-.6 0-1-.4-1-1z',
  crew: 'M7 4.7a1.6 1.6 0 100-3.2 1.6 1.6 0 000 3.2zM7 4.7v4.6M2.8 9.3V7h8.4v2.3M2.8 12.3a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM7 12.3a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM11.2 12.3a1.5 1.5 0 100-3 1.5 1.5 0 000 3z',
  stop: 'M4 4h6v6H4z',
  left: 'M8.5 3.5L5 7l3.5 3.5',
  reload: 'M11.5 7a4.5 4.5 0 11-1.3-3.2L11.5 5M11.5 2v3h-3',
  minus: 'M3 7h8',
  pick: 'M6 11.5H2.5v-9h9V6M6.5 6.5l5.5 2-2.4 1.1L8.5 12z',
  code: 'M4.5 4L1.8 7l2.7 3M9.5 4l2.7 3-2.7 3M8 2.8L6 11.2',
  web: 'M7 1.8a5.2 5.2 0 100 10.4A5.2 5.2 0 007 1.8zM1.8 7h10.4M7 1.8c3 3 3 7.4 0 10.4M7 1.8c-3 3-3 7.4 0 10.4',
  file: 'M3.5 1.8h4.7L11 4.6v7.6H3.5zM8 1.8v3h3',
  copy: 'M4.7 4.7h7v7h-7zM2.3 9.3v-7h7',
  chat: 'M2.5 3.5L6 7l-3.5 3.5M7.5 11h4',
  words: 'M2 3h10v6.5H6.5L4 12V9.5H2zM4.5 5.3h5M4.5 7.2h3',
  clock: 'M7 1.8a5.2 5.2 0 100 10.4A5.2 5.2 0 007 1.8zM7 4.2V7l2 1.3',
  theme: 'M7 2a5 5 0 100 10A5 5 0 007 2zM7 2v10M7 4.6h3.6M7 7h5M7 9.4h3.6',
}

export type IconName = keyof typeof PATHS

export const Icon = ({ name }: { name: IconName }) => (
  <span className="ic" aria-hidden="true">
    <svg viewBox="0 0 14 14">
      <path d={PATHS[name]} />
    </svg>
  </span>
)
