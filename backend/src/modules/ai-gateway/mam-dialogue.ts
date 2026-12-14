import { fold, mealGroups, shoppingLanguage, shoppingLines, type Turn } from './shopping-context';

const greeting = /^(?:(?:xin )?chao|hello|hi|hey)(?: (?:mam|ban|cau|em))?(?: (?:nhe|a|nha|oi))?$/;
const identity =
  /^(?:(?:mam|ban|cau|em)(?: la ai| ten (?:la )?gi| co ten gi)|ten (?:cua )?(?:mam|ban|cau|em) (?:la )?gi|(?:minh|toi) (?:nen )?goi (?:mam|ban|cau|em) la gi|what s your name|what is your name|who are you|what should i call you)$/;
const nameRecall =
  /^(?:(?:mam|ban|cau|em) (?:co |con )?nho ten (?:cua )?(?:minh|toi)(?: la gi| khong)?|(?:ten (?:cua )?(?:minh|toi)|minh ten) (?:la )?gi|do you remember my name|what s my name|what is my name)$/;
const intro =
  /^(?:(?:mình|tôi|tớ|minh|toi|to) tên(?: là)? |(?:mình|tôi|tớ|minh|toi|to) ten(?: la)? |(?:(?:cứ|cu) )?(?:gọi|goi) (?:mình|tôi|minh|toi) (?:là |la )?|my name is |call me )([\p{L}][\p{L}\p{M}'-]*(?: [\p{L}][\p{L}\p{M}'-]*){0,3})[.! ]*$/iu;
function introducedName(message: string) {
  const introduction = message
    .trim()
    .replace(/^(?:(?:xin )?chào|hello|hi)(?: mầm)?[,!.]\s*/iu, '')
    .replace(/\s+(?:nhé|nha|ạ)(?=[.! ]*$)/iu, '');
  const name = intro.exec(introduction)?.[1];
  if (!name || name.length > 48 || /\b(gi|khong|nhe|duoc|la|a)\b/.test(fold(name)))
    return undefined;
  return name;
}

export function dialogueAnswer(message: string, history: Turn[]): string | undefined {
  const words = fold(message)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const english =
    /^(?:hi|hello|hey|good morning|good afternoon|who|what|how|thanks|thank|do you|are you|my name|call me|bye|goodbye|see you|can you)\b/.test(
      words,
    );
  const name = introducedName(message);
  if (name)
    return english
      ? 'Nice to meet you, ' + name + '! I’m Mầm. What are you shopping for today?'
      : 'Rất vui được gặp ' + name + '! Mình là Mầm. Hôm nay bạn muốn mua gì?';

  const question = words
    .replace(/^(?:(?:xin )?chao(?: mam)?|(?:hi|hello|hey)(?: mam)?|mam oi)\s+/, '')
    .replace(/^(?:cho (?:minh )?hoi|xin phep hoi)\s+/, '')
    .replace(/(?: (?:vay|nhi|a|the|nhe|nha))+$/, '');
  if (
    question.length <= 120 &&
    /\b(tieng viet|vietnamese)\b/.test(question) &&
    /\b(noi|hieu|dung|giao tiep|tro chuyen|tra loi|speak|understand|talk|reply|answer)\b/.test(
      question,
    ) &&
    !/\b(tim|mua|don hang|dat hang|tu van|gio hang|search|order|basket|purchase)\b/.test(question)
  )
    return 'Được chứ! Mình nói tiếng Việt được. Bạn cứ hỏi mình bằng tiếng Việt nhé.';

  if (
    /^(?:mam|ban) (?:co )?hieu (?:y minh|minh noi gi|minh dang noi gi|toi noi gi) khong$/.test(
      question,
    )
  )
    return 'Mình đang theo dõi cuộc trò chuyện. Nếu mình hiểu chưa đúng ở câu trước, bạn chỉ cho mình phần cần trả lời nhé.';
  if (identity.test(question) || /^(?:ten (?:la )?gi|ai day|ai vay)$/.test(question))
    return english
      ? 'I’m Mầm, ShopGo’s shopping assistant. You can call me Mầm. How can I help today?'
      : 'Mình tên là Mầm, trợ lý mua sắm của ShopGo. Bạn cứ gọi mình là Mầm nhé! Hôm nay bạn đang cần tìm gì?';

  const knownName = history
    .filter((turn) => turn.role === 'USER')
    .map((turn) => introducedName(turn.content))
    .filter(Boolean)
    .at(-1);
  if (nameRecall.test(question))
    return knownName
      ? english
        ? 'You asked me to call you ' + knownName + '.'
        : 'Bạn giới thiệu với mình là ' + knownName + '.'
      : english
        ? 'You haven’t told me yet. What should I call you?'
        : 'Bạn muốn Mầm gọi bạn là gì nhỉ?';

  if (greeting.test(words) || /^(?:mam oi|good morning|good afternoon|chao buoi sang)$/.test(words))
    return english
      ? 'Hi' +
          (knownName ? ', ' + knownName : '') +
          '! I’m Mầm. What can I help you pick out today?'
      : 'Chào ' + (knownName ?? 'bạn') + '! Mầm đây. Hôm nay bạn muốn mua món gì?';

  if (
    /^(?:(?:mam|ban|cau|em) (?:co )?khoe khong|(?:mam|ban) hom nay the nao|how are you(?: today)?)$/.test(
      question,
    )
  )
    return english
      ? 'I’m doing well, thanks for asking! What’s on your shopping list today?'
      : 'Mầm khỏe, cảm ơn bạn đã hỏi! Hôm nay bạn muốn ghé xem món gì?';

  if (
    /^(?:cam on|cam on (?:mam|ban|em|cau)|thank you|thanks)(?: (?:nhieu|mam|a lot|so much))?$/.test(
      question,
    )
  )
    return english
      ? 'You’re welcome! Just give me a shout if you need anything else.'
      : 'Có gì đâu! Cần tìm thêm món gì thì cứ gọi Mầm nha.';

  if (/^(?:tam biet(?: mam)?|hen gap lai(?: mam)?|bye(?: mam)?|goodbye|see you)$/.test(question))
    return english
      ? 'See you next time! Happy shopping.'
      : 'Hẹn gặp lại bạn! Chúc bạn mua sắm vui vẻ nhé.';

  if (
    /^(?:tro giup|huong dan|(?:mam|ban|em|cau) (?:co the |co )?(?:lam|giup)(?: minh| toi)?(?: duoc)? gi|what can you do|can you help me|help)$/.test(
      question,
    )
  )
    return english
      ? 'I can find products, put together a basket within your budget, or check a ShopGo order. What would you like to do?'
      : 'Mầm có thể giúp bạn tìm món, lên giỏ theo ngân sách hoặc xem tiến độ đơn. Bạn đang cần Mầm giúp phần nào?';

  if (
    /^(?:(?:mam|ban|em) la (?:ai hay nguoi that|ai|bot|nguoi that)|are you (?:an? )?(?:ai|bot|human|real person))$/.test(
      question,
    )
  )
    return english
      ? 'I’m ShopGo’s AI shopping assistant. How can I help you today?'
      : 'Mình là trợ lý AI của ShopGo. Bạn cứ nói chuyện với mình như khi ghé cửa hàng nhé!';
}

export function needsShoppingStore(message: string) {
  const text = shoppingLanguage(message);
  return (
    shoppingLines(text).length > 0 ||
    mealGroups(text).length > 0 ||
    /\b(lap gio|len gio|gio hang|goi y mon|cua hang nay|chon mon|muon mua|them vao gio|shopping basket|shopping list|recipe|this store|add to cart)\b/.test(
      fold(text),
    )
  );
}
