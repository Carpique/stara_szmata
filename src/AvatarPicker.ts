import { AVATARS, DEFAULT_AVATAR, type AvatarId } from './avatars';

const $ = (id: string) => document.getElementById(id)!;

/** The avatars' miniatures: all of them in a row on the title page; later the current one, which rolls out the others. */
export class AvatarPicker {
  private readonly choice = $('choice');
  private readonly switcher = $('switcher');
  private readonly others = $('others');
  private readonly current = $('current');

  /** `choose` is done when the avatar is there, or didn't load. */
  constructor(private readonly choose: (id: AvatarId) => Promise<void>) {
    this.choice.append(...AVATARS.map(({ id }) => this.button(id)));
    // an ordinary mouse wheel only turns up and down
    this.choice.addEventListener('wheel', (e) => {
      if (e.deltaX || !e.deltaY || this.choice.scrollWidth <= this.choice.clientWidth) return;
      e.preventDefault();
      this.choice.scrollLeft += e.deltaY;
    }, { passive: false });

    this.current.addEventListener('click', (e) => {
      this.open(!this.isOpen);
      if (e.detail) this.current.blur(); // clicked, not pressed with a key: Space and Enter are the scene's again
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.isOpen && !this.switcher.contains(e.target as Node)) this.open(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) this.open(false);
    });
  }

  setCurrent(id: AvatarId) {
    const { name } = AVATARS.find((a) => a.id === id)!;
    this.current.title = `${name}: change the avatar`;
    this.current.setAttribute('aria-label', this.current.title);
    this.current.replaceChildren(picture(id));
    this.others.replaceChildren(...AVATARS.filter((a) => a.id !== id).map((a) => this.button(a.id)));
    this.open(false);
  }

  /** Back to the title page. */
  reset() {
    this.open(false);
    this.choice.hidden = false;
  }

  private get isOpen() {
    return this.switcher.classList.contains('open');
  }

  private open(open: boolean) {
    this.switcher.classList.toggle('open', open);
    this.current.setAttribute('aria-expanded', String(open));
    this.others.inert = !open;
    if (open) this.others.scrollTop = this.others.scrollHeight; // it rolls out from the bottom
  }

  private button(id: AvatarId) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'miniature';
    button.classList.toggle('default', id === DEFAULT_AVATAR);
    button.title = AVATARS.find((a) => a.id === id)!.name;
    button.setAttribute('aria-label', button.title);
    button.append(picture(id));
    button.addEventListener('click', () => {
      button.classList.add('loading');
      void this.choose(id).finally(() => {
        button.classList.remove('loading');
        button.blur();
      });
    });
    return button;
  }
}

/** Done when all the miniatures can be shown, or didn't load. */
export async function loadMiniatures() {
  await Promise.allSettled(AVATARS.map(({ id }) => picture(id).decode()));
}

function picture(id: AvatarId) {
  const img = document.createElement('img');
  img.src = `${import.meta.env.BASE_URL}miniatures/${id}.png`;
  img.alt = '';
  img.draggable = false;
  return img;
}
