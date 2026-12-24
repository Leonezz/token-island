import { days } from './sample.js';

const $ = selector => document.querySelector(selector);
const all = selector => Array.from(document.querySelectorAll(selector));
const zh = document.documentElement.lang === 'zh-Hans';
const t = (en, cn) => zh ? cn : en;
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const count = ([input, read, write, output]) => input + read + write + output;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setupPreview() {
  const last = days.length - 1;
  const peak = Math.max(...days.map(d => count(d.totals)));
  const tabs = all('[role="tab"]');
  const rows = $('#rows');
  let index = last;
  let tab = tabs[0];

  function renderRows() {
    const day = days[index];
    const total = count(day.totals);
    rows.replaceChildren();
    rows.scrollTop = 0;
    rows.setAttribute('aria-labelledby', tab.id);
    if (tab.id === 'quotas' || !total) {
      const message = tab.id === 'quotas'
        ? t('This sample has no reported quotas. The Mac app shows the latest limits reported by supported agents.',
            '示例中没有配额记录。Mac 应用会显示支持该功能的编程助手上报的最新配额。')
        : t('No activity on this day. Choose another date.', '这一天没有用量，换个日期试试。');
      rows.append(element('p', message, 'empty'));
      return;
    }
    for (const [key, ...values] of day[tab.id]) {
      const [input, read, write, output, cost] = values;
      const tokens = count(values);
      const label = key === 'other' ? t('Other', '其他') : key;
      const share = tokens / total * 100;
      const item = element('details');
      const agent = /^(claude|openai|gpt|deepseek|opencode)/i.exec(key)?.[1].toLowerCase();
      if (agent) item.dataset.agent = agent === 'gpt' ? 'openai' : agent;
      const summary = element('summary');
      const name = element('span', label, 'name');
      name.title = label;
      const bar = element('span', undefined, 'share');
      bar.setAttribute('aria-hidden', 'true');
      const fill = element('i');
      fill.style.width = share + '%';
      bar.append(fill);
      summary.append(name, bar, element('b', compact.format(tokens)),
        element('span', share.toFixed(share < 10 ? 1 : 0) + '%'));
      const bits = [
        [t('Input', '输入'), input], [t('Cache read', '缓存读取'), read],
        [t('Cache write', '缓存写入'), write], [t('Output', '输出'), output],
      ];
      const breakdown = element('div', undefined, 'breakdown');
      for (const [title, amount] of bits) {
        breakdown.append(element('span', title + ' ' + amount.toLocaleString('en-US')));
      }
      breakdown.append(element('b', t('Est. ', '预估 ') + money.format(cost)));
      item.append(summary, breakdown);
      item.addEventListener('toggle', () => {
        if (!item.open) return;
        const overflow = item.getBoundingClientRect().bottom - rows.getBoundingClientRect().bottom;
        if (overflow > 0) rows.scrollTop += overflow;
      });
      rows.append(item);
    }
  }

  function showReading(i) {
    const date = i === last ? t('Today', '今天') : days[i].date;
    $('#reading').textContent = date + ' · ' + compact.format(count(days[i].totals));
  }

  function selectDay(i) {
    index = i;
    const { date, totals } = days[i];
    const [input, read, write, output, cost, turns] = totals;
    const total = count(totals);
    const previous = i ? count(days[i - 1].totals) : 0;
    const change = previous ? ((total - previous) / previous) * 100 : null;
    $('#day-label').textContent = i === last ? t('Today’s Usage', '今日用量') : date + t(' Usage', ' 用量');
    $('#total').textContent = compact.format(total);
    $('#full').textContent = total.toLocaleString('en-US') + ' tokens';
    $('#full').title = t('Includes cache writes', '含缓存写入') + ' · ' + write.toLocaleString('en-US');
    $('#cost').textContent = money.format(cost);
    $('#turns').textContent = turns + t(' turns', ' 轮对话');
    $('#delta').textContent = change === null ? '' :
      (change >= 0 ? '↑ ' : '↓ ') + Math.abs(change).toFixed(1) + t('% vs prev. day', '% 较前一天');
    const split = [input, read, output];
    all('.meter i').forEach((part, n) => { part.style.flexGrow = split[n]; });
    all('.legend b').forEach((part, n) => { part.textContent = compact.format(split[n]); });
    bars.forEach((bar, n) => {
      bar.tabIndex = n === i ? 0 : -1;
      bar.setAttribute('aria-pressed', String(n === i));
    });
    $('#dates').selectedIndex = i;
    showReading(i);
    renderRows();
  }

  function nextIndex(event, current, length) {
    switch (event.key) {
      case 'Home': return 0;
      case 'End': return length - 1;
      case 'ArrowRight': return (current + 1) % length;
      case 'ArrowLeft': return (current + length - 1) % length;
      default: return null;
    }
  }

  $('#first').textContent = days[0].date;
  const bars = days.map((day, i) => {
    const total = count(day.totals);
    const button = element('button');
    button.type = 'button';
    const date = i === last ? t('Today', '今天') : day.date;
    button.setAttribute('aria-label', date + ' · ' + total.toLocaleString('en-US') + ' tokens');
    const fill = element('i');
    fill.style.height = total / peak * 100 + '%';
    button.append(fill);
    button.addEventListener('click', () => selectDay(i === index ? last : i));
    button.addEventListener('pointerenter', () => showReading(i));
    button.addEventListener('pointerleave', () => showReading(index));
    button.addEventListener('keydown', event => {
      const next = nextIndex(event, i, days.length);
      if (next === null) return;
      event.preventDefault();
      selectDay(next);
      bars[next].focus();
    });
    $('#bars').append(button);
    $('#dates').append(element('option', date));
    return button;
  });
  $('#dates').addEventListener('change', e => selectDay(e.currentTarget.selectedIndex));

  function selectTab(next) {
    tab = next;
    for (const choice of tabs) {
      choice.tabIndex = choice === tab ? 0 : -1;
      choice.setAttribute('aria-selected', String(choice === tab));
    }
    renderRows();
  }

  tabs.forEach((choice, i) => {
    choice.addEventListener('click', () => selectTab(choice));
    choice.addEventListener('keydown', event => {
      const next = nextIndex(event, i, tabs.length);
      if (next === null) return;
      event.preventDefault();
      selectTab(tabs[next]);
      tabs[next].focus();
    });
  });

  const notch = $('.notch');
  const screen = $('#screen');
  function expand(open) {
    notch.setAttribute('aria-expanded', String(open));
    screen.hidden = !open;
    $('.collapse').textContent = open ? t('Collapse', '收起') : t('Expand', '展开');
    $('.reopen').hidden = open;
    $('#demo').classList.toggle('collapsed', !open);
  }
  notch.addEventListener('click', () => expand(screen.hidden));
  $('.reopen').addEventListener('click', () => {
    expand(true);
    notch.focus({ preventScroll: true });
  });
  selectDay(last);
  $('#demo').hidden = false;
}

// Generate text only. The selected SVG stays an offline example even when
// visitors type a valid handle. Unlisted SVGs need no public dashboard link.
function setupEmbeds() {
  const handle = $('#handle');
  const formats = $('#formats');
  const copy = $('[data-copy="markdown"]');
  const images = {
    tokens: [t('Token usage', 'Token 用量'), 'badge.svg?metric=tokens&theme=auto'],
    'chart-heatmap': [t('Token activity', 'Token 用量热力图'), 'chart.svg?type=heatmap&theme=auto'],
    card: [t('Token Island profile', 'Token Island 名片'), 'card.svg?theme=auto'],
  };
  function update() {
    const format = $('input[name="format"]:checked').value;
    const [label, route] = images[format];
    if (handle.value.startsWith('@')) handle.value = handle.value.slice(1);
    const name = handle.value.trim().toLowerCase();
    const valid = /^[a-z0-9_-]{3,32}$/.test(name);
    const invalid = handle.value.trim() !== '' && !valid;
    handle.setAttribute('aria-invalid', String(invalid));
    $('#feedback').textContent = invalid ? t('Use 3–32 letters, numbers, hyphens or underscores.', '请输入 3–32 位英文字母、数字、连字符或下划线。') : '';
    all('.builder img').forEach(img => { img.hidden = !img.src.endsWith('/' + format + '.svg'); });
    $('#markdown').textContent = `![${label}](https://tokens.zhuwenq.cc/u/${valid ? name : 'your-name'}/${route})`;
    copy.disabled = !valid;
  }
  formats.hidden = false;
  $('.builder-controls').hidden = false;
  formats.addEventListener('change', update);
  handle.addEventListener('input', update);
  update();
}

function setupCopy() {
  for (const button of all('[data-copy]')) {
    const target = document.getElementById(button.dataset.copy);
    const label = button.querySelector('span');
    const original = label.textContent;
    let timer;
    label.setAttribute('aria-live', 'polite');
    button.hidden = false;
    button.addEventListener('click', async () => {
      clearTimeout(timer);
      try {
        await navigator.clipboard.writeText(target.textContent);
        label.textContent = t('Copied', '已复制');
      } catch {
        const range = document.createRange();
        range.selectNodeContents(target);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        label.textContent = t('Selected · copy manually', '已选中，请手动复制');
      }
      timer = setTimeout(() => { label.textContent = original; }, 2200);
    });
  }
}

function openAnswer() {
  if (!location.hash) return;
  const answer = document.getElementById(location.hash.slice(1));
  if (answer?.matches('.answers details')) answer.open = true;
}

setupPreview();
setupEmbeds();
setupCopy();
openAnswer();
window.addEventListener('hashchange', openAnswer);
