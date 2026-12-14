import { fold, type Turn } from './shopping-context';
import { shopgoGuide } from './shopgo-guide';

const tidy = (value: string) =>
  fold(value)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const knowledge = shopgoGuide.map((article) => ({
  article,
  phrases: article.aliases.map((alias) => tidy(alias)),
}));
function ranks(message: string) {
  const text = ' ' + tidy(message) + ' ';
  return knowledge
    .map(({ article, phrases }) => {
      const matches = phrases.filter((phrase) => text.includes(' ' + phrase + ' '));
      const weights = matches.map((phrase) =>
        phrase.includes(' ') ? 1 + phrase.split(' ').length * 2 : 2,
      );
      return { article, score: Math.max(0, ...weights) + Math.min(2, matches.length) * 0.25 };
    })
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score);
}
export function relevantGuide(message: string) {
  const ranked = ranks(message);
  const best = ranked[0]?.score ?? 0;
  return ranked
    .filter((result) => result.score >= best * 0.65)
    .slice(0, 3)
    .map((result) => result.article);
}

export function asksForGuide(message: string) {
  const words = tidy(message);
  if (/\b(chinh sach|quy dinh|dieu khoan|policy|cach nau|how to cook|cong thuc nau)\b/.test(words)) return false;
  return (
    /\b(quy trinh|huong dan|cac buoc|lam sao|lam nhu the nao|the nao|cach|o dau|nam o dau|dung de lam gi|hoat dong|de lam gi|la gi|lam duoc gi|co chuc nang gi|co nhung chuc nang nao|nghia la gi|vi sao|tai sao|bat dau tu dau|tu dau den cuoi|chi cho|lien he bang gi|how (?:do|does|can|to|should)|what is|where (?:do|is|can)|why)\b/.test(
      words,
    ) ||
    /\b(?:co|da) (?:ho tro |the )?(?:giao hang|giao tan noi|dat ship|ship ve nha)\b/.test(words) ||
    /\b(?:phai|can) (?:dat coc|tra truoc)\b.*\bkhong\b/.test(words)
  );
}

export function guideArticles(message: string, history: Turn[]) {
  const words = tidy(message);
  const followUp =
    /^(?:roi |vay |the )?(?:sau do|tiep theo|buoc tiep|buoc sau)\b/.test(words) ||
    /^(?:con|the con|vay con|what about) /.test(words);
  const previous = followUp ? history.filter((turn) => turn.role === 'USER').at(-1) : undefined;
  const continueGuide = !!previous && asksForGuide(previous.content);
  if (!asksForGuide(message) && !continueGuide) return [];

  const topics = relevantGuide(message);
  if (topics.length) return topics;
  if (continueGuide) {
    const last = ranks(previous.content)[0]?.article.id;
    const next: Record<string, string> = {
      'tong-quan': 'mua-hang',
      'cua-hang': 'mua-hang',
      'gio-hang': 'thanh-toan',
      'mua-hang': 'theo-doi-don',
      'thanh-toan': 'theo-doi-don',
      'theo-doi-don': 'nhan-hang',
    };
    return shopgoGuide.filter((article) => article.id === next[last ?? '']);
  }
  return [];
}
