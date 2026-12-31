'use strict';
const app = document.getElementById('app');
const nav = document.getElementById('mainNav');
let me = null, pub = null, panelMode = false, selectedSlot = null, selectedSecondSlot = null, selectedService = 'Terapia', selectedPsychologist = null;
const ROLE_LABELS_UI = { administrador_geral:'Administrador geral', administrativo:'Administrativo', rh:'RH', recepcao:'Recepção', psicologo:'Psicóloga/o', empresa:'Empresa parceira', cliente:'Cliente' };
const PAYMENT_METHODS_UI = [['dinheiro','Dinheiro'],['pix','Pix'],['cartao_debito','Cartão de débito'],['cartao_credito','Cartão de crédito'],['transferencia','Transferência'],['boleto','Boleto'],['cheque','Cheque'],['outro','Outro']];
const paymentMethodOptionsHtml = (selected = '', includeEmpty = true) => `${includeEmpty ? '<option value="">Não informar</option>' : ''}${PAYMENT_METHODS_UI.map(([v,l]) => `<option value="${v}" ${v === selected ? 'selected' : ''}>${l}</option>`).join('')}`;
const addressPartsOf = (x = {}) => x.addressParts || {};
function addressFieldsHtml(x = {}) { const a = addressPartsOf(x); return `
  <label>Rua<input name="addressStreet" maxlength="160" autocomplete="address-line1" value="${esc(a.street || '')}" placeholder="Rua / avenida"></label>
  <label>Número<input name="addressNumber" maxlength="20" value="${esc(a.number || '')}" placeholder="Nº"></label>
  <label>Complemento<input name="addressComplement" maxlength="80" autocomplete="address-line2" value="${esc(a.complement || '')}" placeholder="Apto, bloco..."></label>
  <label>Bairro<input name="addressDistrict" maxlength="80" value="${esc(a.district || '')}"></label>
  <label>Cidade<input name="addressCity" maxlength="80" autocomplete="address-level2" value="${esc(a.city || '')}"></label>
  <label>UF<input name="addressState" maxlength="2" autocomplete="address-level1" value="${esc(a.state || '')}" placeholder="MG"></label>
  <label>CEP<input name="addressZipCode" inputmode="numeric" maxlength="9" autocomplete="postal-code" value="${esc(a.zipCode || '')}" placeholder="00000-000"></label>`; }
const addressPayloadFromForm = (fd) => ({ street:String(fd.get('addressStreet')||'').trim(), number:String(fd.get('addressNumber')||'').trim(), complement:String(fd.get('addressComplement')||'').trim(), district:String(fd.get('addressDistrict')||'').trim(), city:String(fd.get('addressCity')||'').trim(), state:String(fd.get('addressState')||'').trim().toUpperCase(), zipCode:String(fd.get('addressZipCode')||'').trim() });
const STATUS_LABELS = { active:'Ativo', pending:'Pendente', pending_invite:'Aguardando aceite', inactive:'Inativo', confirmed:'Confirmada', held:'Reservada', completed:'Realizada', no_show:'Falta', cancelled:'Cancelada', expired:'Expirada', paid:'Pago', sent:'Enviado', sent_test:'Enviado (teste)', error:'Erro no e-mail', not_sent:'Não enviado', refunded:'Reembolsado', refund_pending:'Reembolso pendente', refund:'Reembolso pendente', archived:'Arquivado', courtesy:'Cortesia', pay_later:'Pagar depois', unpaid:'Não pago', failed:'Recusado', exhausted:'Esgotado', review:'Em revisão', partially_paid:'Parcialmente pago', partially_refunded:'Reembolso parcial', refund_pending:'Reembolso pendente', voided:'Anulado', queued:'Na fila', sending:'Enviando', uncertain:'Tentativa incerta', opted_out:'Opt-out' };
const statusLabel = (v) => STATUS_LABELS[v] || v || '—';
const CLINIC_TIME_ZONE = 'America/Sao_Paulo'; // agenda sempre neste fuso, independente do navegador
const CLINIC_WHATSAPP_DISPLAY = '+55 31 98396-9223';
const CLINIC_WHATSAPP_URL = 'https://wa.me/5531983969223?text=' + encodeURIComponent('Olá! Gostaria de informações sobre o atendimento online e o agendamento na PSI Social.');
const WHATSAPP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.2 14.2c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.4-.7-2.9-1.2-4.7-4.1-4.9-4.3-.1-.2-1.1-1.5-1.1-2.9s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .6l-.4.6-.4.5c-.1.1-.3.3-.1.6.2.3.8 1.4 1.8 2.2 1.2 1.1 2.3 1.5 2.6 1.6.3.1.5.1.7-.1l1-1.2c.2-.3.4-.2.7-.1l2.1 1c.3.2.5.3.6.4 0 .1 0 .7-.2 1.2Z"/></svg>';
function whatsappLinkHtml(className = 'btn whatsapp-btn', label = 'Falar no WhatsApp') {
  return `<a class="${className}" href="${CLINIC_WHATSAPP_URL}" target="_blank" rel="noopener noreferrer" aria-label="${label} da PSI Social">${WHATSAPP_ICON}<span>${label}</span></a>`;
}
function syncWhatsappFloat() {
  let el = document.getElementById('whatsappFloat');
  if (!el) {
    el = document.createElement('a');
    el.id = 'whatsappFloat';
    el.className = 'whatsapp-float';
    el.href = CLINIC_WHATSAPP_URL;
    el.target = '_blank';
    el.rel = 'noopener noreferrer';
    el.setAttribute('aria-label', 'Falar com a PSI Social no WhatsApp');
    el.title = 'Falar com a PSI Social no WhatsApp';
    el.innerHTML = WHATSAPP_ICON; // v28: só o símbolo, sem texto (aria-label identifica)
    document.body.appendChild(el);
  }
  // Público (deslogado, cliente ou equipe fora do painel): sempre visível.
  // Oculto no painel da equipe (#painel) e em qualquer renderização do
  // dashboard/perfil da equipe, mesmo se ela vier de um link antigo.
  el.hidden = Boolean(panelMode || (typeof isStaff === 'function' && isStaff() && ['dashboard', 'profile'].includes(currentView)));
}
const fmtDateOnly = (v) => {
  if (!v) return '—';
  if (v.length === 10) { const [y, m, d] = v.split('-'); return `${d}/${m}/${y}`; }
  return new Date(v).toLocaleDateString('pt-BR', { timeZone: CLINIC_TIME_ZONE });
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtPhone = (v) => { const d = String(v || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, ''); return d.length === 11 ? `(${d.slice(0,2)}) ${d.slice(2,7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0,2)}) ${d.slice(2,6)}-${d.slice(6)}` : String(v || ''); };
const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtDate = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: CLINIC_TIME_ZONE, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

const SERVICE_INFO = {
  Terapia: 'Escuta e cuidado psicológico, sem precisar se identificar com um tema específico.',
  Ansiedade: 'Atendimento relacionado a vivências de ansiedade, com avaliação individual.',
  'Depressão': 'Cuidado em momentos de tristeza persistente e perda de energia.',
  Infantil: 'Atendimento infantil online, com participação dos responsáveis desde o primeiro contato.',
};
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: CLINIC_TIME_ZONE, hour: '2-digit', minute: '2-digit' });
const capFirst = (t) => { const x = String(t || ''); return x ? x[0].toLocaleUpperCase('pt-BR') + x.slice(1) : x; };
const fmtDayLong = (iso) => capFirst(new Date(iso).toLocaleDateString('pt-BR', { timeZone: CLINIC_TIME_ZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
const clinicParts = (iso) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone: CLINIC_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
}).formatToParts(new Date(iso)).map(p => [p.type, p.value]));
const dayKey = (iso) => { const p = clinicParts(iso); return `${p.year}-${p.month}-${p.day}`; };
const clinicHour = (iso) => Number(clinicParts(iso).hour) % 24;
let toastTimer = null;
function toast(msg) {
  const t = document.getElementById('toast'); if (!t) return;
  clearTimeout(toastTimer); t.textContent = msg; t.classList.add('show');
  toastTimer = setTimeout(() => { t.classList.remove('show'); t.textContent = ''; }, 4200);
}
/* Modal: estado derivado dos overlays reais.
   v76: overflow:hidden sozinho não trava o gesto no iOS Safari —
   passar o dedo sobre o popup/backdrop rolava a página de fundo
   (texto fantasma no vídeo do Willian), mesmo sem rolagem no popup.
   Trava completa: body fixo deslocado pela posição atual (fundo
   congelado exatamente onde estava), html sem rolagem/overscroll e,
   ao fechar o último modal, restaura estilos e a posição original.
   A rolagem interna do popup continua livre (ver guarda de gesto
   em enhanceModal). */
let modalScrollLock = null;
function lockModalScroll() {
  if (modalScrollLock) return;
  const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
  const scrollbar = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
  modalScrollLock = {
    scrollY,
    top: document.body.style.top,
    paddingRight: document.body.style.paddingRight,
  };
  document.documentElement.classList.add('modal-open');
  document.body.classList.add('modal-open');
  document.body.style.top = `-${scrollY}px`;
  if (scrollbar) document.body.style.paddingRight = `${scrollbar}px`;
}
function unlockModalScroll() {
  document.documentElement.classList.remove('modal-open');
  document.body.classList.remove('modal-open');
  document.body.style.removeProperty('overflow');
  document.body.style.removeProperty('margin-right');
  document.documentElement.style.removeProperty('overflow');
  document.documentElement.style.removeProperty('padding-right');
  if (!modalScrollLock) {
    document.body.style.removeProperty('top');
    document.body.style.removeProperty('padding-right');
    return;
  }
  const { scrollY, top, paddingRight } = modalScrollLock;
  modalScrollLock = null;
  if (top) document.body.style.top = top; else document.body.style.removeProperty('top');
  if (paddingRight) document.body.style.paddingRight = paddingRight;
  else document.body.style.removeProperty('padding-right');
  window.scrollTo(0, scrollY);
}
function syncModalOpenState() {
  const open = Boolean(document.querySelector('.modal-overlay'));
  if (open) lockModalScroll(); else unlockModalScroll();
  return open;
}
/* Guarda de gesto do modal: o dedo/roda só rola o elemento interno
   que realmente tem rolagem; no backdrop, em conteúdo que cabe na
   tela ou nas bordas da área rolável, o gesto é contido e nunca
   encadeia para a página de fundo (scroll chaining do iOS). */
function modalScrollableFrom(overlay, target) {
  let el = target instanceof Element ? target : null;
  while (el && el !== overlay) {
    const style = getComputedStyle(el);
    if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1) return el;
    el = el.parentElement;
  }
  return null;
}
function guardModalGesture(overlay) {
  let lastTouchY = null;
  overlay.addEventListener('touchstart', (e) => {
    lastTouchY = e.touches.length === 1 ? e.touches[0].clientY : null;
  }, { passive: true });
  overlay.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1 || lastTouchY === null) return;
    const y = e.touches[0].clientY;
    const deltaY = lastTouchY - y; // >0: dedo sobe, conteúdo rola p/ baixo
    lastTouchY = y;
    const scroller = modalScrollableFrom(overlay, e.target);
    if (!scroller) { e.preventDefault(); return; }
    const atTop = scroller.scrollTop <= 0;
    const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    if ((atTop && deltaY < 0) || (atBottom && deltaY > 0)) e.preventDefault();
  }, { passive: false });
  overlay.addEventListener('wheel', (e) => {
    const scroller = modalScrollableFrom(overlay, e.target);
    if (!scroller) { e.preventDefault(); return; }
    const atTop = scroller.scrollTop <= 0;
    const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    if ((atTop && e.deltaY < 0) || (atBottom && e.deltaY > 0)) e.preventDefault();
  }, { passive: false });
}
let modalReturnFocus = null;
/* v65: voltar do navegador fecha o popup de cadastro/pagamento.
   Esses modais ganham uma entrada própria no histórico (mesma URL):
   o primeiro "voltar" só fecha o popup, sem trocar de tela nem perder
   as escolhas. Fechar no X/fora/Esc limpa a marca da entrada atual. */
let modalHistorySeq = 0;
function registerModalHistory(overlay) {
  if (!overlay || overlay._historyId) return;
  const id = ++modalHistorySeq;
  overlay._historyId = id;
  try { history.pushState({ ...(history.state || {}), psiModal: id }, '', location.href); } catch (_) { overlay._historyId = 0; }
}
function clearModalHistoryMark(overlay) {
  if (!overlay || !overlay._historyId) return;
  const id = overlay._historyId;
  overlay._historyId = 0;
  try {
    if (history.state && history.state.psiModal === id) {
      const state = { ...history.state }; delete state.psiModal;
      history.replaceState(state, '', location.href);
    }
  } catch (_) { /* histórico indisponível: popup fecha do mesmo jeito */ }
}
const modalOverlays = () => [...document.querySelectorAll('.modal-overlay')];
const modalFocusable = (overlay) => [...overlay.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
  .filter(el => !el.hidden && el.offsetParent !== null);
function focusModal(overlay) {
  const target = overlay.querySelector('input:not([type="hidden"]):not([disabled]),select:not([disabled]),textarea:not([disabled])')
    || modalFocusable(overlay).find(el => !el.classList.contains('modal-close-x'))
    || overlay.querySelector('.modal-card');
  if (target) { if (!target.hasAttribute('tabindex') && target.classList.contains('modal-card')) target.tabIndex = -1; target.focus({ preventScroll: true }); }
}
function closeModal(overlay, { invokeCancel = true } = {}) {
  if (!overlay || !overlay.isConnected || overlay._busy) return;
  if (invokeCancel && typeof overlay._modalCloseAction === 'function') {
    const action = overlay._modalCloseAction;
    overlay._modalCloseAction = null;
    try { action(); } catch (_) { /* nunca prender o popup */ }
    // A ação pode rerenderizar a tela (o observador limpa este overlay)
    // ou restaurar o nó oculto. Se nada disso aconteceu, fecha aqui.
    setTimeout(() => { if (overlay.isConnected) unmountModal(overlay); }, 0);
    return;
  }
  unmountModal(overlay);
}
function enhanceModal(overlay) {
  if (!overlay || overlay.dataset.modalEnhanced) return overlay;
  overlay.dataset.modalEnhanced = '1';
  const card = overlay.querySelector('.modal-card') || overlay.firstElementChild;
  if (card) {
    card.classList.add('modal-card', 'action-modal-card');
    if (!card.hasAttribute('role')) card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    const ownClose = card.querySelector('.modal-close-x,.modal-close,[data-modal-own-close]');
    card.querySelectorAll(':scope > .modal-close-x').forEach((el, i) => { if (ownClose && el !== ownClose) el.remove(); else if (i > 0) el.remove(); });
    if (!ownClose) {
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'modal-close-x'; x.textContent = '×';
      x.setAttribute('aria-label', 'Fechar'); x.title = 'Fechar (Esc)';
      x.addEventListener('click', () => closeModal(overlay));
      card.prepend(x);
    }
  }
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeModal(overlay); });
  guardModalGesture(overlay);
  return overlay;
}
/* Altura visível real (teclado do celular encolhe a área no iOS/Android):
   modais de cadastro/pagamento usam --vvh/--vvt para a ação principal
   continuar acima do teclado. */
function syncViewportVars() {
  const vv = window.visualViewport;
  const root = document.documentElement.style;
  root.setProperty('--vvh', `${Math.round(vv ? vv.height : window.innerHeight)}px`);
  root.setProperty('--vvt', `${Math.round(vv ? vv.offsetTop : 0)}px`);
}
syncViewportVars();
window.addEventListener('resize', syncViewportVars);
window.addEventListener('orientationchange', syncViewportVars);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncViewportVars);
  window.visualViewport.addEventListener('scroll', syncViewportVars);
}
let modalMounting = false;
function mountModal(overlay) {
  modalMounting = true;
  try { return mountModalInner(overlay); } finally { modalMounting = false; }
}
function mountModalInner(overlay) {
  // v101: um modal por vez. Ao abrir outro (ex.: Editar a partir da
  // ficha), o anterior fecha de verdade — nada fica sobreposto atrás.
  // O nó anterior volta ao lugar original "segurado" (não reabre pelo
  // observador enquanto o novo estiver aberto) e reabre ao fechar o novo.
  if (overlay.dataset.stackModal === '1') overlay.style.zIndex = '3000';
  modalOverlays().forEach(prev => {
    if (prev === overlay || overlay.dataset.stackModal === '1') return;
    const node = prev._modalNode;
    const placeholder = prev._modalPlaceholder;
    if (node) {
      node.dataset.modalHeld = '1';
      if (placeholder && placeholder.isConnected) placeholder.before(node);
      else if (node.isConnected) node.remove();
    }
    if (placeholder) placeholder.remove();
    prev._modalCloseAction = null;
    unmountModal(prev);
  });
  if (overlay.dataset.stackModal !== '1' && !modalOverlays().length && document.activeElement && document.activeElement !== document.body) modalReturnFocus = document.activeElement;
  enhanceModal(overlay);
  document.body.appendChild(overlay);
  if (overlay.dataset.historyModal === '1') registerModalHistory(overlay);
  syncModalOpenState();
  requestAnimationFrame(() => focusModal(overlay));
  return overlay;
}
function unmountModal(overlay) {
  if (overlay) { clearModalHistoryMark(overlay); overlay.remove(); }
  syncModalOpenState();
  // v101: fechou o último modal -> libera o nó segurado (ficha) para
  // reabrir pelo observador, voltando de onde a pessoa estava.
  if (!modalMounting && !modalOverlays().length) {
    const held = document.querySelectorAll('[data-modal-held="1"]');
    if (held.length) {
      held.forEach(n => { delete n.dataset.modalHeld; });
      queueModalize();
    }
  }
  if (!modalOverlays().length && modalReturnFocus && modalReturnFocus.isConnected) {
    modalReturnFocus.focus({ preventScroll: true });
    modalReturnFocus = null;
  }
}
document.addEventListener('keydown', (e) => {
  const overlays = modalOverlays();
  const top = overlays[overlays.length - 1];
  if (e.key === 'Escape') {
    const popup = document.getElementById('notificationPopup');
    if (top) { e.preventDefault(); closeModal(top); }
    else if (popup && !popup.hidden) {
      popup.hidden = true;
      document.getElementById('notificationBell')?.setAttribute('aria-expanded', 'false');
      document.getElementById('notificationBell')?.focus({ preventScroll: true });
    }
    return;
  }
  if (e.key !== 'Tab' || !top) return;
  const items = modalFocusable(top);
  if (!items.length) { e.preventDefault(); return; }
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && (document.activeElement === first || !top.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (document.activeElement === last || !top.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
});
window.addEventListener('popstate', () => {
  const overlays = modalOverlays();
  const top = overlays[overlays.length - 1];
  if (!top || !top._historyId) return;
  // Voltou para uma entrada anterior à do popup: fecha limpo, sem
  // navegar para outra tela e preservando as escolhas já salvas.
  if (!history.state || history.state.psiModal !== top._historyId) {
    top._busy = false;
    closeModal(top);
  }
});
window.addEventListener('pageshow', (e) => {
  if (!e.persisted) return;
  // Voltou do Mercado Pago (bfcache): a página renasce com o popup no
  // estado "criando pedido" e botões travados. Fecha limpo e destrava
  // a rolagem; as escolhas continuam guardadas para tentar de novo.
  modalOverlays().forEach(overlay => {
    overlay._busy = false;
    overlay.querySelectorAll('button[disabled]').forEach(b => { b.disabled = false; });
    if (overlay.dataset.historyModal === '1') closeModal(overlay);
  });
  syncModalOpenState();
});
/* Popup/drawer para ações dentro das telas: o formulário/ficha sai da
   lista e abre sobre ela. Um marcador fica no lugar original; se a tela
   rerenderizar (salvar/cancelar), o marcador some e o popup antigo é
   limpo, abrindo o novo estado quando ele existir. */
function openNodeModal(node, { title = '', drawer = false, wide = false, closeAction = null } = {}) {
  if (!node || node.closest('.modal-overlay')) return null;
  const placeholder = node.isConnected ? document.createElement('span') : null;
  if (placeholder) { placeholder.hidden = true; placeholder.dataset.modalPlaceholder = '1'; node.before(placeholder); }
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay action-modal-overlay' + (drawer ? ' drawer-overlay' : '');
  const card = document.createElement('div');
  card.className = 'modal-card action-modal-card' + (drawer ? ' drawer-card' : '') + (wide ? ' action-modal-wide' : '');
  card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true');
  if (title) {
    const head = document.createElement('div');
    head.className = 'action-modal-head';
    const h = document.createElement('h2'); h.textContent = title;
    head.appendChild(h); card.appendChild(head);
    card.setAttribute('aria-label', title);
  }
  node.classList.add('in-action-modal');
  // v59: título do modal não duplica o título interno nem o Fechar interno (só X)
  const innerHead = node.querySelector(':scope > .section-head, :scope > div > .section-head');
  if (innerHead && title) {
    innerHead.classList.add('modal-inner-head-dedup');
    innerHead.querySelectorAll('h2,h3,button').forEach(el => el.classList.add('modal-inner-dup'));
  }
  card.appendChild(node);
  overlay.appendChild(card);
  overlay._modalPlaceholder = placeholder;
  overlay._modalNode = node;
  overlay._modalCloseAction = closeAction;
  return mountModal(overlay);
}
const modalCancelButton = (node) => [...node.querySelectorAll('button')].find(b =>
  ['cancel-form', 'mark-paid-cancel'].includes(b.dataset.manualAction || '')
  || /^(cancelar|fechar|voltar)$/i.test((b.textContent || '').trim()));
function modalizeInlineActions() {
  // Limpa popups cujo marcador sumiu numa rerenderização.
  modalOverlays().forEach(overlay => {
    if (overlay._modalPlaceholder && !overlay._modalPlaceholder.isConnected) unmountModal(overlay);
    else if (overlay._modalNode && (!overlay._modalNode.isConnected || overlay._modalNode.hidden)) unmountModal(overlay);
  });
  const specs = [
    ['#manualPatientFormCard', n => ({ title: n.querySelector('h3')?.textContent || 'Cliente', wide: true,
      closeAction: () => modalCancelButton(n)?.click() })],
    ['#staffFormCard', n => ({ title: n.querySelector('h3')?.textContent || 'Funcionário', wide: true,
      closeAction: () => modalCancelButton(n)?.click() })],
    ['#ideaFormCard', () => ({ title: 'Nova ideia de marketing', wide: true,
      closeAction: () => window.toggleMarketingForm && window.toggleMarketingForm(false) })],
    ['.finance-entry-card', () => ({ title: 'Nova despesa ou receita', wide: true,
      closeAction: () => window.toggleFinanceEntry && window.toggleFinanceEntry(false) })],
    ['#clientEditForm', () => ({ title: 'Editar dados do cliente', wide: true,
      closeAction: () => window.toggleClientEdit && window.toggleClientEdit(false) })],
    ['#settingsForm', () => ({ title: 'Editar operação da clínica', wide: true,
      closeAction: () => window.toggleSettingsForm && window.toggleSettingsForm(false) })],
    ['#emailConfigForm', () => ({ title: 'Configurar e-mail automático', wide: true,
      closeAction: () => window.toggleEmailForm && window.toggleEmailForm(false) })],
    ['#waitlistFormBox:not([hidden])', n => ({ title: 'Adicionar à lista de espera', wide: true,
      closeAction: () => { window.toggleWaitlistForm && window.toggleWaitlistForm(false); restoreModalNode(n); } })],
    ['#rhNotificationFormBox:not([hidden])', n => ({ title: 'Enviar notificação do RH', wide: true,
      closeAction: () => { n.hidden = true; const btn = [...document.querySelectorAll('button')].find(b => /enviar notificação/i.test(b.textContent || '') && b.hidden); if (btn) btn.hidden = false; restoreModalNode(n); } })],
    ['.manual-pay-form', n => ({ title: 'Marcar consulta como paga',
      closeAction: () => modalCancelButton(n)?.click() })],
    ['.psych-link-edit:not([hidden])', n => ({ title: n.id.startsWith('schedreq-') ? 'Solicitar reagendamento' : 'Link da sessão', wide: true,
      closeAction: () => { n.hidden = true; restoreModalNode(n); } })],
    ['#deleteStaffBox > section', n => ({ title: 'Excluir funcionário', closeAction: () => modalCancelButton(n)?.click() })],
    ['#inviteResult > section, #staffResult > section', n => ({ title: n.querySelector('h3')?.textContent || 'Resultado',
      closeAction: () => n.remove() })],
    ['.staff-details:not([hidden])', n => {
      const article = n.closest('.staff-card');
      const name = article?.querySelector('.staff-card-main strong')?.textContent || 'Funcionário';
      const btn = article?.querySelector('.staff-details-btn');
      return { title: `Ficha — ${name}`, drawer: true, wide: true,
        closeAction: () => { if (btn) { btn.click(); restoreModalNode(n); } else { n.hidden = true; restoreModalNode(n); } } };
    }],
    ['.patient-row-details', n => {
      const article = n.closest('.patient-row');
      const name = article?.querySelector('.patient-row-name strong')?.textContent || 'Cliente';
      const btn = article?.querySelector('[data-manual-action="toggle-details"], button[onclick^="toggleClientDetails"]');
      return { title: `Ficha — ${name}`, drawer: true, wide: true,
        closeAction: () => { if (btn) btn.click(); } };
    }],
  ];
  // v102: formulário de ação tem prioridade sobre a ficha. Na
  // rerenderização (Editar a partir da ficha), formulário e ficha
  // nascem juntos na página; sem isto a ficha abria por cima e o
  // formulário ficava escondido dentro dela ("clico em Editar e não
  // aparece nada"). Com formulário aberto, a ficha espera na página
  // e volta sozinha ao fechar/salvar (nova rerenderização sem form).
  const actionFormOpen = Boolean(document.querySelector(
    '#clientEditForm, #manualPatientFormCard, .manual-pay-form'));
  let opened = false;
  specs.forEach(([selector, make]) => {
    if (actionFormOpen && selector === '.patient-row-details') return;
    document.querySelectorAll(selector).forEach(node => {
      if (node.closest('.modal-overlay') || node.dataset.modalHeld === '1') return;
      const opts = make(node);
      if (opts && openNodeModal(node, opts)) opened = true;
    });
  });
  return opened;
}
function restoreModalNode(node) {
  const overlay = node.closest('.modal-overlay');
  if (!overlay) return;
  const placeholder = overlay._modalPlaceholder;
  if (placeholder && placeholder.isConnected) placeholder.before(node);
  if (placeholder) placeholder.remove();
  unmountModal(overlay);
}
let modalizeQueued = false;
function queueModalize() {
  if (modalizeQueued) return;
  modalizeQueued = true;
  requestAnimationFrame(() => { modalizeQueued = false; modalizeInlineActions(); });
}
new MutationObserver(queueModalize).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
/* Substitui prompt() nativo por popup da PSI Social. Retorna null ao cancelar. */
function promptModal({ title, label, placeholder = '', multiline = false, required = false, confirmLabel = 'Confirmar', inputType = 'text', initialValue = '' } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay action-modal-overlay';
    overlay.innerHTML = `<div class="modal-card action-modal-card" role="dialog" aria-modal="true" aria-label="${esc(title || label || 'Informação')}">
      <div class="action-modal-head"><h2>${esc(title || 'Informação')}</h2></div>
      <form class="form-grid prompt-modal-form">
        <label class="span-2">${esc(label || '')}${multiline
          ? `<textarea name="value" rows="4" maxlength="2000" placeholder="${esc(placeholder)}" ${required ? 'required' : ''}>${esc(initialValue)}</textarea>`
          : `<input name="value" type="${esc(inputType)}" maxlength="1000" placeholder="${esc(placeholder)}" value="${esc(initialValue)}" ${inputType === 'number' ? 'min="0" step="0.01" inputmode="decimal"' : ''} ${required ? 'required' : ''}>`}</label>
        <div class="modal-actions span-2">
          <button type="button" class="btn" data-prompt-cancel>Cancelar</button>
          <button type="submit" class="btn primary">${esc(confirmLabel)}</button>
        </div>
      </form></div>`;
    let done = false;
    const finish = (value) => { if (done) return; done = true; unmountModal(overlay); resolve(value); };
    overlay._modalCloseAction = () => finish(null);
    overlay.querySelector('[data-prompt-cancel]').addEventListener('click', () => finish(null));
    overlay.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      finish(String(new FormData(e.target).get('value') || '').trim());
    });
    mountModal(overlay);
  });
}
function confirmModal(message, { confirmLabel = 'Confirmar', cancelLabel = 'Voltar', danger = false } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay action-modal-overlay';
    overlay.innerHTML = `<div class="modal-card action-modal-card" role="alertdialog" aria-modal="true" aria-label="Confirmação">
      <div class="action-modal-head"><h2>Confirmar</h2></div>
      <p style="white-space:pre-line">${esc(message)}</p>
      <div class="modal-actions"><button type="button" class="btn" data-confirm-no>${esc(cancelLabel)}</button>
      <button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-confirm-yes>${esc(confirmLabel)}</button></div></div>`;
    let done=false; const finish=v=>{if(done)return;done=true;unmountModal(overlay);resolve(v);};
    overlay._modalCloseAction=()=>finish(false);
    overlay.querySelector('[data-confirm-no]').onclick=()=>finish(false);
    overlay.querySelector('[data-confirm-yes]').onclick=()=>finish(true);
    mountModal(overlay);
  });
}
const inFlight = new Set();
async function guarded(key, fn) { if (inFlight.has(key)) return; inFlight.add(key); try { return await fn(); } finally { inFlight.delete(key); } }
async function api(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(path, { credentials: 'same-origin', signal: controller.signal, headers: { 'Content-Type': 'application/json' }, ...options });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { const err = new Error(body.error || 'Algo deu errado. Tente novamente.'); err.status = res.status; err.code = body.code || null; throw err; }
    return body;
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('A conexão demorou demais. Verifique sua internet e tente novamente — sem pagar de novo.');
    if (err instanceof TypeError) throw new Error('Sem conexão com o servidor. Verifique sua internet e tente novamente.');
    throw err;
  } finally { clearTimeout(timeout); }
}
/* Funil agregado (v104): sessão anônima só nesta aba/dia, sem IP,
   página, atendimento ou dado pessoal enviado. Equipe/empresa não conta. */
function funnelSessionId() {
  try {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const saved = JSON.parse(sessionStorage.getItem('psi_funnel_session') || 'null');
    if (saved && saved.date === today && /^[A-Za-z0-9_-]{16,80}$/.test(saved.id || '')) return saved.id;
    const bytes = new Uint8Array(18); crypto.getRandomValues(bytes);
    const id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    sessionStorage.setItem('psi_funnel_session', JSON.stringify({ date: today, id }));
    return id;
  } catch (_) { return ''; }
}
function sendFunnelEvent(event) {
  if (panelMode || isStaff() || isCompanyUi()) return;
  const sessionId = funnelSessionId();
  if (!sessionId) return;
  fetch('/api/public/funnel-event', { method: 'POST', credentials: 'same-origin', keepalive: true,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event, sessionId }) }).catch(() => null);
}
document.addEventListener('click', (e) => {
  const pf = e.target.closest('[data-patient-files]');
  if (pf) { window.openPatientFiles(pf.dataset.patientFiles, pf.dataset.patientName); return; }
  const ef = e.target.closest('[data-employee-files]');
  if (ef) { window.openEmployeeFiles(ef.dataset.employeeFiles, ef.dataset.employeeName); return; }
  const ds = e.target.closest('[data-delete-staff]');
  if (ds) { window.openDeleteStaff(ds.dataset.deleteStaff, ds.dataset.staffName); return; }
  const cd = e.target.closest('[data-confirm-delete-staff]');
  if (cd) { window.confirmDeleteStaff(cd.dataset.confirmDeleteStaff, cd.dataset.staffName); return; }
  const cp = e.target.closest('[data-copy-value]');
  if (cp) { window.copyTextValue(cp.dataset.copyValue); }
});
const VIEW_TITLES = { home: 'PSI Social | Psicologia online', services: 'Atendimentos | PSI Social', plans: 'Agendar | PSI Social', terms: 'Termos e privacidade | PSI Social', login: 'Entrar | PSI Social', forgot: 'Esqueci minha senha | PSI Social', register: 'Criar conta | PSI Social', dashboard: 'Painel da equipe | PSI Social', clientArea: 'Minha área | PSI Social', clientProfile: 'Minha conta | PSI Social', profile: 'Minha conta | PSI Social', activate: 'Ativar conta | PSI Social', booking: 'Agendar consulta | PSI Social', companies: 'Para empresas | PSI Social', companyArea: 'Painel da empresa | PSI Social', companyInvite: 'Convite da empresa | PSI Social' };
function setViewTitle(view) { if (VIEW_TITLES[view]) document.title = VIEW_TITLES[view]; }
/* Links diretos compartilháveis das páginas públicas (hash, sem recarregar):
   #inicio, #atendimentos, #agendar, #termos, #entrar, #criar-conta,
   #esqueci-senha. #contratacao/#planos antigos caem em Agendar > planos.
   Equipe (admin/psicóloga/funcionários) trabalha em shell separado:
   #painel e #painel/<tela> (ex.: #painel/agenda, #painel/conta), sem
   header/footer públicos. "Minha área" no site público abre o painel em
   nova aba; cliente mantém a área normal, sem hash de painel. */
const PUBLIC_HASHES = { home: '#inicio', services: '#atendimentos', plans: '#agendar', terms: '#termos', login: '#entrar', register: '#criar-conta', forgot: '#esqueci-senha', booking: '#agendar', clientArea: '#minha-area', clientProfile: '#minha-conta', companies: '#para-empresas', companyArea: '#painel-empresa' };
const HASH_VIEWS = { ...Object.fromEntries(Object.entries(PUBLIC_HASHES).map(([v, h]) => [h.slice(1), v])), contratacao: 'plans', planos: 'plans' };
/* Agendar é a única porta: primeira etapa escolhe consulta avulsa ou
   plano de créditos. null = mostrar a escolha. */
let bookingEntryMode = null;
let bookingEntryRequested = false;
const PANEL_TAB_SLUGS = { overview: 'visao-geral', appointments: 'agenda', clients: 'clientes', companies: 'empresas', manualPatients: 'clientes', psychAgenda: 'minha-agenda', finance: 'financeiro', team: 'equipe', marketing: 'marketing', settings: 'configuracoes', audit: 'auditoria', agenda: 'agenda', manual: 'clientes', notifications: 'notificacoes', whatsapp: 'whatsapp' };
let currentView = 'home';
let appReady = false;
const STAFF_ROLES_UI = ['administrador_geral', 'administrativo', 'rh', 'recepcao', 'psicologo'];
const ROLE_PRIORITY_UI = ['administrador_geral', 'administrativo', 'rh', 'recepcao', 'psicologo', 'empresa', 'cliente'];
const userRolesUi = (u = me) => {
  const legacy = { admin:'administrador_geral', administrador:'administrador_geral', finance:'administrativo', financeiro:'administrativo', hr:'rh', rh:'rh', reception:'recepcao', 'recepção':'recepcao', psychologist:'psicologo', psicologa:'psicologo', 'psicóloga':'psicologo', client:'cliente' };
  const fromRoles = Array.isArray(u?.roles) ? u.roles : String(u?.roles || '').split(',');
  const raw = [...fromRoles, u?.role].filter(Boolean);
  const normalized = [...new Set(raw.map(r => legacy[String(r).trim().toLowerCase()] || String(r).trim().toLowerCase()))];
  return ROLE_PRIORITY_UI.filter(r => normalized.includes(r));
};
const hasRoleUi = (role, u = me) => userRolesUi(u).includes(role);
const hasAnyRoleUi = (roles, u = me) => roles.some(r => hasRoleUi(r, u));
const roleLabelUi = (u = me) => userRolesUi(u).map(r => ROLE_LABELS_UI[r] || r).join(' + ');
const isStaff = () => Boolean(me && hasAnyRoleUi(STAFF_ROLES_UI));
const isClientUi = () => Boolean(me && hasRoleUi('cliente'));
const isCompanyUi = () => Boolean(me && hasRoleUi('empresa'));
const isPureClientUi = () => isClientUi() && !isStaff();
const isPsychologistOnlyUi = () => hasRoleUi('psicologo') && !hasAnyRoleUi(['administrador_geral', 'administrativo', 'rh', 'recepcao']);
function panelRouteFromHash() {
  let key = ''; try { key = decodeURIComponent(location.hash.replace(/^#\/?/, '')).toLowerCase(); } catch (_) { key = ''; }
  if (key === 'painel') return { view: 'dashboard', tab: null };
  if (key.startsWith('painel/')) {
    const tab = key.slice('painel/'.length).split('/')[0] || null;
    return { view: tab === 'conta' ? 'profile' : 'dashboard', tab };
  }
  return null;
}
function panelHashFor(view, tab) {
  if (view === 'profile') return '#painel/conta';
  const slug = tab ? (PANEL_TAB_SLUGS[tab] || tab) : null;
  return slug && slug !== 'visao-geral' ? `#painel/${slug}` : '#painel';
}
function setPanelMode(on) {
  panelMode = Boolean(on);
  document.body.classList.toggle('panel-mode', panelMode);
  renderPanelBar();
  syncWhatsappFloat();
}
function renderPanelBar() {
  const bar = document.getElementById('panelBar');
  if (!bar) return;
  if (!panelMode || !isStaff()) { bar.hidden = true; bar.innerHTML = ''; return; }
  bar.hidden = false;
  bar.innerHTML = `<button type="button" class="panel-hamburger" id="panelHamburger" aria-label="Abrir menu do painel" aria-expanded="false" aria-controls="panelSidebar" onclick="togglePanelSidebar()"><svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button><a class="panel-brand" href="#painel" aria-label="PSI Social — painel da equipe">
      <span class="brand-mark" aria-hidden="true">Ψ</span>
      <span>PSI Social<small>Painel da equipe</small></span></a>
    <span class="panel-user"><strong>${esc(me.name)}</strong><small>${esc(roleLabelUi())}</small></span>
    <nav class="panel-actions" aria-label="Painel da equipe">
      <span class="notification-wrap"><button type="button" class="panel-btn notification-bell" id="notificationBell" aria-label="Notificações" title="Notificações" aria-haspopup="dialog" aria-expanded="false"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg><span class="notification-count" id="notificationCount" hidden>0</span></button><span id="notificationPopup" hidden></span></span>
      <button type="button" class="panel-btn panel-back" aria-label="Voltar ao site público" onclick="backToPublicSite()"><span aria-hidden="true">←</span> <span class="panel-back-label">Voltar ao site público</span></button>
      <button type="button" class="panel-btn panel-logout" data-nav="logout">Sair</button>
    </nav>`;
  syncPanelSidebar(document.documentElement.classList.contains('panel-nav-open'));
  bindNotificationPopup();
}
/* Menu do painel no celular (v155): hambúrguer abre a sidebar como
   drawer; fecha ao escolher um item, tocar fora, Esc ou ao voltar
   para tela larga. aria-expanded sempre sincronizado. */
function syncPanelSidebar(open) {
  document.documentElement.classList.toggle('panel-nav-open', open);
  const btn = document.getElementById('panelHamburger');
  if (btn) {
    btn.setAttribute('aria-expanded', String(open));
    btn.setAttribute('aria-label', open ? 'Fechar menu do painel' : 'Abrir menu do painel');
  }
}
window.closePanelSidebar = () => syncPanelSidebar(false);
window.togglePanelSidebar = () => {
  const open = !document.documentElement.classList.contains('panel-nav-open');
  syncPanelSidebar(open);
  if (open) document.querySelector('#panelSidebar .ux-nav-item')?.focus({ preventScroll: true });
};
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !document.documentElement.classList.contains('panel-nav-open')) return;
  syncPanelSidebar(false);
  document.getElementById('panelHamburger')?.focus({ preventScroll: true });
});
window.addEventListener('resize', () => {
  if (window.innerWidth > 760 && document.documentElement.classList.contains('panel-nav-open')) syncPanelSidebar(false);
});
document.addEventListener('click', (e) => {
  const notifPopup = document.getElementById('notificationPopup');
  if (notifPopup && !notifPopup.hidden && !e.target.closest('.notification-wrap')) {
    notifPopup.hidden = true;
    document.getElementById('notificationBell')?.setAttribute('aria-expanded', 'false');
  }
  if (!document.documentElement.classList.contains('panel-nav-open')) return;
  if (e.target.closest('.ux-nav-item')) syncPanelSidebar(false);
  else if (!e.target.closest('.ux-side') && !e.target.closest('.panel-hamburger')) syncPanelSidebar(false);
});
let notificationPopupData = null;
async function refreshNotificationPopup() {
  const count = document.getElementById('notificationCount');
  if (!count || !isStaff()) return;
  try {
    const out = await api('/api/notifications');
    notificationPopupData = out;
    const unread = out.unread || 0;
    count.hidden = !unread; count.textContent = unread > 99 ? '99+' : String(unread);
    document.getElementById('notificationBell')?.setAttribute('aria-label', unread ? `Notificações, ${unread} não lida(s)` : 'Notificações');
  } catch (_) { count.hidden = true; }
}
function bindNotificationPopup() {
  const bell = document.getElementById('notificationBell');
  const popup = document.getElementById('notificationPopup');
  if (!bell || !popup) return;
  refreshNotificationPopup();
  bell.addEventListener('click', async () => {
    const opening = popup.hidden;
    popup.hidden = !opening;
    bell.setAttribute('aria-expanded', String(opening));
    if (!opening) return;
    popup.innerHTML = '<span class="notification-popup-card">Carregando notificações…</span>';
    try {
      const out = await api('/api/notifications');
      notificationPopupData = out;
      const items = out.items || [];
      popup.innerHTML = `<span class="notification-popup-card" role="dialog" aria-label="Notificações recentes">
        <span class="section-head"><strong>Notificações recentes</strong><span class="row-actions">${out.unread ? `<button type="button" class="btn" onclick="markAllNotificationsRead()">Marcar todas lidas</button>` : ''}<button type="button" class="modal-close-x notification-close-x" aria-label="Fechar notificações" onclick="closeNotificationPopup()">×</button></span></span>
        ${items.length ? items.slice(0,5).map(n => `<span class="notification-popup-item ${n.readAt ? 'is-read' : 'is-unread'}"><strong>${esc(n.title)}</strong><span>${esc(n.body || '')}</span><small class="muted">${fmtDate(n.createdAt)}${n.senderName ? ' · ' + esc(n.senderName) : ''}</small>${notificationActionsHtml(n)}</span>`).join('') : '<span class="muted">Nenhuma notificação.</span>'}
        <span class="row-actions"><button type="button" class="btn" onclick="openAllNotifications()">Ver todas</button></span>
      </span>`;
      refreshNotificationPopup();
    } catch (e) { popup.innerHTML = `<span class="notification-popup-card">${esc(e.message)}</span>`; }
  });
}
window.closeNotificationPopup = () => { const popup = document.getElementById('notificationPopup'); if (popup) popup.hidden = true; document.getElementById('notificationBell')?.setAttribute('aria-expanded', 'false'); document.getElementById('notificationBell')?.focus({ preventScroll: true }); };
window.backToPublicSite = () => navigateToView('home', { focusHeading: true });
function openStaffPanel(tab) {
  const url = `${location.pathname}${location.search}${panelHashFor('dashboard', tab)}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}
function markCurrentNav(v) {
  nav.querySelectorAll('[data-nav]').forEach(b => {
    if (b.dataset.nav === v || (['booking', 'plans'].includes(v) && b.dataset.nav === 'booking')) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}
/* Foco no título após navegação iniciada pelo usuário (clique/hash):
   leitor de tela e teclado começam no conteúdo novo. Não foca na carga
   inicial nem com modal aberto; telas assíncronas são aguardadas por
   até ~2,5s, desistindo se o usuário já moveu o foco para outro lugar. */
function focusViewHeading() {
  const startActive = document.activeElement;
  let tries = 0;
  const attempt = () => {
    if (document.querySelector('.modal-overlay')) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== startActive && !app.contains(active)) return;
    const h1 = app.querySelector('h1');
    if (h1) { h1.tabIndex = -1; h1.focus({ preventScroll: true }); return; }
    if (++tries <= 30) setTimeout(attempt, 80);
  };
  attempt();
}
function navigateToView(v, { updateHash = true, panelTab = null, focusHeading = false, replaceHash = false } = {}) {
  if (!views[v]) return false;
  // Equipe: dashboard/profile vivem no shell #painel; demais telas são públicas.
  const staffPanelView = isStaff() && ['dashboard', 'profile'].includes(v);
  currentView = v;
  setViewTitle(v);
  if ((v === 'dashboard' && me && !isStaff()) || v === 'clientArea') document.title = 'Minha área | PSI Social';
  markCurrentNav(v);
  setPanelMode(staffPanelView || (panelMode && !me && v === 'login'));
  if (updateHash) {
    const writeHash = (url) => { if (replaceHash) history.replaceState(null, '', url); else history.pushState(null, '', url); };
    if (staffPanelView) {
      const h = panelHashFor(v, panelTab);
      if (location.hash !== h) writeHash(h);
    } else if (PUBLIC_HASHES[v] && location.hash !== PUBLIC_HASHES[v]) writeHash(PUBLIC_HASHES[v]);
    else if (!PUBLIC_HASHES[v] && location.hash && !panelMode) writeHash(location.pathname + location.search);
  }
  views[v](panelTab);
  renderPanelBar();
  syncWhatsappFloat();
  window.scrollTo({ top: 0 });
  if (focusHeading) focusViewHeading();
  return true;
}
function viewFromHash() {
  let key = ''; try { key = decodeURIComponent(location.hash.replace(/^#\/?/, '')).toLowerCase(); } catch (_) { key = ''; }
  return HASH_VIEWS[key] || null;
}
window.addEventListener('hashchange', () => {
  if (!appReady) return;
  const panel = panelRouteFromHash();
  if (panel) {
    if (!me) { setPanelMode(true); currentView = 'login'; setViewTitle('login'); views.login(); return; }
    if (!isStaff()) return navigateToView(isClientUi() ? 'clientArea' : 'dashboard'); // cliente puro: área normal
    if (me.mustChangePassword) return navigateToView('profile', { updateHash: false });
    return navigateToView(panel.view, { updateHash: false, panelTab: panel.tab, focusHeading: true });
  }
  const v = viewFromHash();
  if (!v) return; // ignora #app (skip-link) e hashes desconhecidos
  if (me && ['login', 'register', 'forgot'].includes(v)) return navigateToView(isCompanyUi() ? 'companyArea' : isStaff() && !isClientUi() ? 'dashboard' : 'clientArea', { focusHeading: true, replaceHash: true });
  // Equipe pura em link público de contratação/agendamento (#contratacao,
  // #planos, #agendar): vai para o shell #painel substituindo a entrada
  // do histórico. Sem isso o dashboard renderizava fora do painel (com
  // WhatsApp flutuante) e o "voltar" caía de novo no link público.
  if (isStaff() && !isClientUi() && ['plans', 'booking'].includes(v)) return navigateToView('dashboard', { focusHeading: true, replaceHash: true });
  if (v === currentView && !panelMode && v !== 'plans') return;
  navigateToView(v, { updateHash: false, focusHeading: true });
});
function renderNav() {
  // Topo limpo: Agendar em destaque + Entrar/Minha área sempre visíveis.
  // Demais itens inline no desktop; no celular, atrás do hambúrguer
  // (sem rolagem horizontal escondendo o Entrar).
  const link = ([v, l]) => `<button type="button" class="nav-link" data-nav="${v}">${l}</button>`;
  const links = [['home', 'Início'], ['services', 'Atendimentos'], ['companies', 'Para empresas'], ['terms', 'Termos']];
  let actions = '';
  if (isStaff()) {
    if (isClientUi()) {
      actions += '<button type="button" class="nav-cta" data-nav="booking">Agendar</button>';
      links.push(['clientArea', 'Área do cliente']);
    }
    actions += '<a class="nav-panel-link nav-cta-alt" href="#painel" target="_blank" rel="noopener noreferrer">Painel da equipe <span aria-hidden="true">↗</span></a>';
    links.push(['logout', 'Sair']);
  } else if (isCompanyUi()) {
    actions = '<button type="button" class="nav-cta" data-nav="companyArea">Painel da empresa</button>';
    links.push(['logout', 'Sair']);
  } else if (me) {
    actions = '<button type="button" class="nav-cta" data-nav="booking">Agendar</button>'
      + '<button type="button" class="nav-enter" data-nav="clientArea">Minha área</button>';
    links.push(['logout', 'Sair']);
  } else {
    actions = '<button type="button" class="nav-cta" data-nav="booking">Agendar</button>'
      + '<button type="button" class="nav-enter" data-nav="login">Entrar</button>';
  }
  nav.innerHTML = `<span class="nav-links" id="navLinks">${links.map(link).join('')}</span>`
    + `<span class="nav-actions">${actions}</span>`
    + '<button type="button" class="nav-burger" id="navBurger" aria-label="Abrir menu" aria-expanded="false" aria-controls="navLinks"><svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>';
  nav.classList.remove('nav-open');
  document.getElementById('navBurger')?.addEventListener('click', () => {
    const open = nav.classList.toggle('nav-open');
    document.getElementById('navBurger')?.setAttribute('aria-expanded', String(open));
    document.getElementById('navBurger')?.setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
  });
  markCurrentNav(currentView);
  renderPanelBar();
  syncWhatsappFloat();
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !nav.classList.contains('nav-open')) return;
  if (document.querySelector('.modal-overlay')) return; // Esc é do modal
  nav.classList.remove('nav-open');
  const burger = document.getElementById('navBurger');
  burger?.setAttribute('aria-expanded', 'false');
  burger?.setAttribute('aria-label', 'Abrir menu');
  burger?.focus({ preventScroll: true });
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#mainNav')) {
    nav.classList.remove('nav-open');
    document.getElementById('navBurger')?.setAttribute('aria-expanded', 'false');
  }
  const el = e.target.closest('[data-nav]');
  if (!el) return;
  e.preventDefault();
  const v = el.dataset.nav;
  if (v === 'booking') sendFunnelEvent('booking_click');
  if (v === 'logout') return logout();
  if (el.dataset.bookingMode) bookingEntryMode = el.dataset.bookingMode;
  else if (v === 'booking') bookingEntryMode = null; // Agendar sempre começa na escolha avulsa x plano
  nav.classList.remove('nav-open');
  document.getElementById('navBurger')?.setAttribute('aria-expanded', 'false');
  if (isStaff() && !panelMode && ['dashboard', 'profile'].includes(v)) {
    return window.open(`${location.pathname}${location.search}${panelHashFor(v)}`, '_blank', 'noopener,noreferrer');
  }
  navigateToView(v, { focusHeading: true });
});
async function logout() { await api('/api/auth/logout', { method: 'POST' }); try { sessionStorage.removeItem('psiGuestBooking'); sessionStorage.removeItem('psi_pending_booking'); sessionStorage.removeItem('psi_pending_plan'); } catch(_){} pendingBookingRestore = null; me = null; setPanelMode(false); renderNav(); navigateToView('home'); toast('Você saiu da conta.'); }

/* ---------- Repaginação UX v15: áreas com navegação própria ----------
   Desktop: menu lateral fixo. Celular: barra inferior fixa rolável.
   Painéis do cliente trocam sem recarregar (IDs/handlers preservados);
   listas grandes usam paginação do servidor (nunca renderiza tudo). */
const uxInitials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map(x => x[0]).join('').toUpperCase();
function uxSideNav({ label, items, foot = '' }) {
  const btn = ([id, text, icon, opts = {}]) => {
    if (opts.nav) return `<button type="button" class="ux-nav-item" data-nav="${opts.nav}"><span class="ux-nav-icon" aria-hidden="true">${icon}</span><span class="ux-nav-label">${text}</span></button>`;
    if (opts.onclick) return `<button type="button" class="ux-nav-item ${opts.active ? 'active' : ''}" ${opts.active ? 'aria-current="page"' : ''} onclick="${opts.onclick}"><span class="ux-nav-icon" aria-hidden="true">${icon}</span><span class="ux-nav-label">${text}</span>${opts.badge ? `<span class="ux-nav-badge">${esc(opts.badge)}</span>` : ''}</button>`;
    return `<button type="button" class="ux-nav-item ${opts.active ? 'active' : ''}" data-ux-tab="${id}" ${opts.active ? 'aria-current="page"' : ''} onclick="uxTab(this,'${id}')"><span class="ux-nav-icon" aria-hidden="true">${icon}</span><span class="ux-nav-label">${text}</span>${opts.badge ? `<span class="ux-nav-badge">${esc(opts.badge)}</span>` : ''}</button>`;
  };
  return `<aside class="ux-side" id="panelSidebar" aria-label="${esc(label)}">
    <div class="ux-side-user"><span class="ux-avatar" aria-hidden="true">${esc(uxInitials(me.name))}</span>
      <span class="ux-side-user-text"><strong>${esc(me.name)}</strong><small>${esc(roleLabelUi())}</small></span></div>
    <nav class="ux-nav" aria-label="${esc(label)}">${items.map(item => item.group
      ? `<span class="ux-nav-group" aria-hidden="true">${esc(item.group)}</span>`
      : btn(item)).join('')}</nav>
    ${foot ? `<div class="ux-side-foot">${foot}</div>` : ''}
  </aside>`;
}
window.uxTab = (btn, tab, openBooking = false) => {
  const shell = btn.closest('.client-area, .ux-shell') || document.querySelector('.client-area, .ux-shell');
  if (!shell) return;
  shell.querySelectorAll('[data-ux-panel]').forEach(panel => { panel.hidden = panel.dataset.uxPanel !== tab; });
  shell.querySelectorAll('[data-ux-tab]').forEach(b => {
    const on = b.dataset.uxTab === tab;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  if (tab === 'agendar' && openBooking) {
    if (window.setClientBookingMode) window.setClientBookingMode('avulsa');
    const panel = document.getElementById('bookingPanel');
    const openBtn = document.getElementById('openBooking');
    if (panel && panel.hidden && openBtn) openBtn.click();
    else if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
};
window.setClientBookingMode = (mode) => {
  bookingEntryMode = mode;
  document.querySelectorAll('#clientBookingChoice [data-booking-choice]').forEach(btn => {
    const on = btn.dataset.bookingChoice === mode;
    btn.classList.toggle('selected', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  const avulsa = document.getElementById('clientAvulsaSection');
  const planos = document.getElementById('clientPlanSection');
  if (avulsa) avulsa.hidden = !['avulsa','quinzenal','corporate','family'].includes(mode);
  if (planos) planos.hidden = mode !== 'planos';
  const head = document.getElementById('clientBookingSectionTitle');
  if (head) head.textContent = mode === 'corporate' ? 'Convênio da empresa: escolha dia e horário' : mode === 'family' ? 'Familiar vinculado: escolha dia e horário' : mode === 'quinzenal' ? 'Pacote quinzenal: escolha a primeira data e horário' : 'Consulta avulsa: escolha dia e horário';
  document.dispatchEvent(new CustomEvent('psi-booking-mode', { detail: mode }));
  const note = document.getElementById('clientBookingChannelNote');
  if (note) {
    const co = window.__clientCompanyOverview || {};
    note.textContent = mode === 'quinzenal'
      ? `Pacote quinzenal: 2 consultas por ${money(biweeklyPackageInfo().price)}, pagas de uma vez. A segunda fica 15 dias depois da primeira, em horário livre que você escolhe naquele dia.`
      : mode === 'corporate' && co.membership
      ? `Valor do convênio: ${money(co.membership.price)}. Você paga ${money(co.membership.employeeAmount)}${co.membership.companyAmount ? ` e a empresa subsidia ${money(co.membership.companyAmount)}` : ''}. Limite: 1 por semana e 4 por mês. Uso atual: ${co.membership.usageWeek}/1 nesta semana e ${co.membership.usageMonth}/4 neste mês.`
      : mode === 'family' && co.familyBenefit
        ? `Consulta de familiar vinculado: ${money(co.familyBenefit.price)}, paga integralmente por você. Sem subsídio e sem relatório à empresa.`
        : 'Você pode agendar consulta avulsa ou usar 1 crédito de plano, se tiver. Plano é opcional.';
  }
};
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-ux-tab="agendar"]')) sendFunnelEvent('booking_click');
  const btn = e.target.closest('#clientBookingChoice [data-booking-choice]');
  if (!btn) return;
  window.setClientBookingMode(btn.dataset.bookingChoice);
  btn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
/* Paginação reutilizável: meta = {total,page,limit,totalPages,hasNext,hasPrev}
   handler é o nome de uma função global que recebe (kind, page). */
function paginationHtml(meta, handler, kind, label = 'registros') {
  if (!meta || !meta.total) return '';
  const { total, page, limit, totalPages } = meta;
  const from = (page - 1) * limit + 1;
  const to = Math.min(total, page * limit);
  if (totalPages <= 1) return `<p class="muted small ux-page-info">${total} ${label}</p>`;
  const nums = [...new Set([1, page - 1, page, page + 1, totalPages].filter(n => n >= 1 && n <= totalPages))].sort((a, b) => a - b);
  let last = 0;
  const numBtns = nums.map(n => {
    const gap = last && n - last > 1 ? '<span class="ux-page-gap" aria-hidden="true">…</span>' : '';
    last = n;
    return `${gap}<button type="button" class="ux-page-btn ${n === page ? 'active' : ''}" ${n === page ? 'aria-current="page"' : ''} onclick="${handler}('${kind}',${n})" aria-label="Página ${n}">${n}</button>`;
  }).join('');
  return `<nav class="ux-pagination" aria-label="Paginação">
    <span class="muted small">Mostrando ${from}–${to} de ${total} ${label}</span>
    <span class="ux-page-btns">
      <button type="button" class="ux-page-btn" ${page <= 1 ? 'disabled' : ''} onclick="${handler}('${kind}',${page - 1})" aria-label="Página anterior">‹ Anterior</button>
      ${numBtns}
      <button type="button" class="ux-page-btn" ${page >= totalPages ? 'disabled' : ''} onclick="${handler}('${kind}',${page + 1})" aria-label="Próxima página">Próxima ›</button>
    </span></nav>`;
}


/* Escolha inicial do Agendar: consulta avulsa ou plano de créditos.
   Preços factuais, sem promoção/chamariz; Bruna/CRP identificados. */
const biweeklyPackageInfo = () => (pub && pub.biweeklyPackage) || { id: 'quinzenal-2', name: 'Pacote quinzenal', appointments: 2, price: 200, perAppointment: 100, intervalDays: 15 };
const packageSecondDayKey = (slot) => { if (!slot) return ''; const [y, m, d] = dayKey(slot).split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + 15)); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`; };
const packageSecondDayLong = (slot) => slot ? fmtDayLong(new Date(new Date(slot).getTime() + 15 * 864e5).toISOString()) : '';
// Grade de horários livres de um dia (reusada na 2ª consulta do pacote).
function daySlotGridHtml(schedule, selected, attr) {
  const label = { livre: 'Livre', ocupado: 'Ocupado', indisponivel: 'Indisponível' };
  const cell = (item) => {
    const free = item.status === 'livre';
    const on = free && item.slot === selected;
    return `<button type="button" class="day-slot ${item.status} ${on ? 'selected' : ''}" ${free ? `${attr}="${esc(item.slot)}"` : 'disabled'} aria-pressed="${on}" aria-label="${item.hour} horas, ${label[item.status]}"><strong>${esc(fmtTime(item.slot) || `${item.hour}:00`)}</strong><span>${label[item.status]}</span></button>`;
  };
  return `<p class="day-slot-legend"><span class="dot livre"></span> Livre <span class="dot ocupado"></span> Ocupado <span class="dot indisponivel"></span> Indisponível</p>
    <section class="day-period"><p class="time-label">Manhã</p><div class="day-slot-grid">${schedule.filter(x => x.hour < 12).map(cell).join('')}</div></section>
    <section class="day-period"><p class="time-label">Tarde</p><div class="day-slot-grid">${schedule.filter(x => x.hour >= 12).map(cell).join('')}</div></section>`;
}
const packageBadgeHtml = (a) => a && a.packageId ? `<span class="badge">Pacote quinzenal ${a.packageIndex || ''}/${a.packageOccurrences || 2}</span>` : '';
function bookingChoiceHtml(selected = null, credits = 0, company = null) {
  const pkg = biweeklyPackageInfo();
  return `<div class="booking-choice-grid" role="group" aria-label="Como você quer agendar?">
    <button type="button" class="booking-choice ${selected === 'avulsa' ? 'selected' : ''}" aria-pressed="${selected === 'avulsa'}" data-booking-choice="avulsa">
      <strong>Consulta avulsa</strong>
      <span>Marque uma consulta, sem contratar plano. Primeira consulta: ${money(pub.prices.first)}. Demais: ${money(pub.prices.follow)} cada (${money(pub.prices.deposit)} ao agendar + ${money(pub.prices.deposit)} antes).</span>
      <span class="booking-choice-cta">Escolher dia e hora →</span>
    </button>
    <button type="button" class="booking-choice ${selected === 'quinzenal' ? 'selected' : ''}" aria-pressed="${selected === 'quinzenal'}" data-booking-choice="quinzenal">
      <strong>Pacote quinzenal</strong>
      <span>2 consultas por ${money(pkg.price)}, pagas de uma vez. Você escolhe a primeira data e o horário da segunda, 15 dias depois.</span>
      <span class="booking-choice-cta">Escolher dia e hora →</span>
    </button>
    <button type="button" class="booking-choice ${selected === 'planos' ? 'selected' : ''}" aria-pressed="${selected === 'planos'}" data-booking-choice="planos">
      <strong>Plano de créditos <span class="muted small">(opcional)</span></strong>
      <span>Para quem quer continuidade, sem mensalidade: compre créditos e use 1 por consulta, dentro da validade.${credits ? ` Você tem ${credits} crédito(s) disponível(is).` : ''}</span>
      <span class="booking-choice-cta">Ver planos →</span>
    </button>
    ${company?.membership ? `<button type="button" class="booking-choice ${selected === 'corporate' ? 'selected' : ''}" aria-pressed="${selected === 'corporate'}" data-booking-choice="corporate">
      <strong>Convênio da empresa</strong>
      <span>${esc(company.membership.companyName)} · valor da sessão ${money(company.membership.price)} · você paga ${money(company.membership.employeeAmount)}${company.membership.companyAmount ? ` · empresa subsidia ${money(company.membership.companyAmount)}` : ''}. Limite de 1 por semana e 4 por mês.</span>
      <span class="booking-choice-cta">Escolher dia e hora →</span>
    </button>` : ''}
    ${company?.familyBenefit ? `<button type="button" class="booking-choice ${selected === 'family' ? 'selected' : ''}" aria-pressed="${selected === 'family'}" data-booking-choice="family">
      <strong>Familiar vinculado</strong>
      <span>Consulta por ${money(company.familyBenefit.price)}, paga integralmente por você. Sem subsídio e sem relatório à empresa.</span>
      <span class="booking-choice-cta">Escolher dia e hora →</span>
    </button>` : ''}
  </div>
  <p class="muted small">Valores conferidos antes de qualquer pagamento.</p>`;
}
function planCardsHtml() {
  return `<div class="grid plan-grid">${pub.plans.map(pl => `<article class="card plan-card"><h3>${pl.name}</h3><p class="price">${money(pl.price)}</p><p class="muted">${pl.credits} consultas<br>Validade de ${pl.validityLabel}</p><button type="button" class="btn primary btn-block" aria-label="Contratar plano ${esc(pl.name)}" onclick="buyPlan('${pl.id}')">Contratar</button></article>`).join('')}</div>
  <p class="muted small">Sem mensalidade. Créditos liberados após a confirmação do pagamento. Parcelamento em até 10x pode ter acréscimo do Mercado Pago/cartão, por conta do cliente; o total final aparece antes de pagar. Ao tocar em Contratar, você revisa o resumo — nenhum pedido é criado até tocar em Continuar pagamento.</p>
  <details class="faq-item"><summary>Cancelamento</summary><p>Reembolso integral em até 7 dias da contratação online e antes da sessão. Depois, retenção de 20% com mais de 72h, 30% entre 72h e 24h, e sem reembolso com menos de 24h ou falta. Detalhes nos <button type="button" class="link-btn" data-nav="terms">Termos</button>.</p></details>`;
}

function termsHtml() {
    // Valores vindos da API pública (mesma fonte do agendamento); o
    // fallback é o factual vigente, caso a API não traga os campos.
    const prices = { first: 100, follow: 160, deposit: 80, ...(pub && pub.prices ? pub.prices : {}) };
    const plans = (pub && Array.isArray(pub.plans) && pub.plans.length) ? pub.plans : [
      { name: 'Essencial', credits: 4, price: 610, validityLabel: '60 dias' },
      { name: 'Continuidade', credits: 8, price: 1150, validityLabel: '90 dias' },
      { name: 'Semestral', credits: 24, price: 3260, validityLabel: '6 meses' },
      { name: 'Anual', credits: 48, price: 6140, validityLabel: '12 meses' },
    ];
    const planLines = plans.map(pl => `${esc(pl.name)}: ${pl.credits} consultas por ${money(pl.price)}, com validade de ${esc(pl.validityLabel)}`).join('; ');
    const pkg = biweeklyPackageInfo();
    return `<div class="card terms-card">
    <p><strong>PSI Social</strong> · Clínica de psicologia online. Quem atende: Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168.</p>
    <h2>Serviço</h2><p>Atendimentos online de terapia, ansiedade, depressão e infantil, em sessões de 50 minutos, em dias úteis, das 8h às 19h, horário de Brasília. O link da sessão é enviado pela psicóloga entre 24h e 2h antes.</p>
    <h2>Valores e pagamento</h2><p>Primeira consulta ${money(prices.first)}; demais ${money(prices.follow)} (${money(prices.deposit)} ao agendar + ${money(prices.follow - prices.deposit)} antes da sessão). Planos de créditos, sem mensalidade: ${planLines}. A validade dos créditos é contada da confirmação do pagamento e cada consulta usa 1 crédito dentro desse prazo. O pagamento é online, via Mercado Pago, por Pix ou cartão; não trabalhamos com boleto. Parcelamento em até 10x pode ter acréscimo do Mercado Pago/cartão por conta do cliente, mostrado antes do pagamento. A pré-marcação segura o horário por 10 minutos.</p>
    <h2>Pacote quinzenal</h2><p>O pacote quinzenal reúne 2 consultas por ${money(pkg.price)}, pagas de uma vez na contratação. As duas datas são escolhidas na compra: a segunda consulta fica 15 dias depois da primeira, em horário livre escolhido na compra. Para cancelamento e reembolso, cada consulta do pacote vale ${money(pkg.perAppointment)} e segue a escala de cancelamento destes Termos. Remarcar ou cancelar uma das consultas não altera a outra.</p>
    <h2>Cancelamento e arrependimento</h2><p>Reembolso integral em até 7 dias da contratação online e antes da sessão. Depois: retenção de 20% do valor total com mais de 72h de antecedência, 30% entre 72h e 24h, e sem reembolso com menos de 24h ou falta. Créditos de plano são devolvidos em cancelamento com pelo menos 24h.</p>
    <h2>Convênio com empresas e familiares</h2><p>Empresas parceiras têm login próprio e cadastram funcionários com nome completo, CPF, telefone e e-mail. O funcionário recebe convite individual, cria ou confirma a própria senha e aceita consentimento específico antes da ativação. As condições comerciais do convênio são definidas em proposta e contrato com a empresa e apresentadas ao funcionário vinculado antes do aceite e do agendamento. Conforme o modelo contratado, a empresa pode subsidiar integralmente, compartilhar o custo com o funcionário ou deixar o pagamento integral a cargo do funcionário pelo convênio. Limite de 1 consulta por semana e 4 por mês pelo convênio. Falta e cancelamento com menos de 24h contam no limite; cancelamento com pelo menos 24h reembolsa a parte paga pelo funcionário e não gera cobrança de subsídio. Toda segunda-feira, quando houve utilização na semana anterior, a empresa recebe por e-mail o relatório semanal e o boleto do subsídio com vencimento em 7 dias, somente com nome, quantidade de sessões e valor do subsídio, para controle e faturamento. Sem utilização, nenhum relatório é enviado. Conteúdo clínico, diagnóstico, tipo de atendimento e data/horário detalhado nunca são informados à empresa. Cada funcionário pode indicar até 2 familiares com contas próprias, nas condições apresentadas na conta vinculada, sem subsídio e sem relatório à empresa. O benefício do familiar termina se o funcionário ou a empresa forem desativados.</p>
    <h2>Sigilo e LGPD</h2><p>Dados administrativos, financeiros e clínicos são tratados separadamente. Anotações clínicas são acessíveis somente à psicóloga responsável pelo atendimento; administração não acessa conteúdo clínico. Dados são usados para agendamento, pagamento e atendimento, conforme a LGPD. Você pode solicitar acesso, correção ou exclusão pelos canais oficiais da clínica, observadas as obrigações legais de guarda.</p>
    <h2>Contato e seus direitos</h2><p>Contato administrativo: <a href="mailto:administrativo@psisocialonline.com.br">administrativo@psisocialonline.com.br</a> ou WhatsApp <a href="${CLINIC_WHATSAPP_URL}" target="_blank" rel="noopener noreferrer">${CLINIC_WHATSAPP_DISPLAY}</a>. Por esses canais você pode pedir acesso, correção ou exclusão dos seus dados, observadas as obrigações legais de guarda de prontuário e de registros financeiros.</p>
    <h2>Cookies</h2><p>Usamos apenas um cookie essencial de sessão para manter você conectado(a) à sua área. Não usamos cookies de publicidade neste site.</p>
    <h2>Emergência</h2><p>Este serviço não substitui atendimento de emergência. Em risco imediato, procure serviço de emergência ou ligue CVV 188 (24h, gratuito).</p>
    <p class="muted small">Termos e política de privacidade da PSI Social, versão ${esc((pub && pub.termsVersion) || '1.5')}. Em caso de dúvida antes de contratar, fale com a clínica pelo WhatsApp.</p>
    </div>`;
  }
function openTermsModal() {
  const overlay=document.createElement('div');
  overlay.className='modal-overlay action-modal-overlay terms-modal-overlay'; overlay.dataset.stackModal='1';
  overlay.innerHTML=`<div class="modal-card action-modal-card terms-modal-card" role="dialog" aria-modal="true" aria-label="Termos e privacidade"><h2>Termos e privacidade</h2>${termsHtml()}<div class="modal-actions"><button type="button" class="btn primary" data-close-terms>Voltar</button></div></div>`;
  overlay.querySelector('[data-close-terms]').addEventListener('click',()=>unmountModal(overlay));
  mountModal(overlay);
}
document.addEventListener('click',(e)=>{ if(e.target.closest('[data-open-terms]')){ e.preventDefault(); openTermsModal(); } });
const views = {
  home() {
    app.innerHTML = `
    <div class="hero hero-clean">
      <div class="hero-copy">
        <p class="eyebrow">Clínica de psicologia online</p>
        <h1>Cuidado psicológico, com calma e sigilo.</h1>
        <p class="lead">Sessões online de 50 minutos, em dias úteis. Você escolhe o atendimento, a data e o horário — sem sair de casa.</p>
        <div class="hero-actions">
          <button class="btn primary btn-lg" data-nav="booking">Quero agendar agora</button>
          <button class="btn btn-lg" data-nav="services">Ver atendimentos</button>
        </div>
        <ul class="hero-facts" aria-label="Informações do atendimento">
          <li><strong>50 minutos</strong><span>por sessão, por vídeo</span></li>
          <li><strong>Sigilo profissional</strong><span>conforme a ética da psicologia</span></li>
          <li><strong>Horário marcado</strong><span>confirmação após o pagamento</span></li>
        </ul>
      </div>
      <aside class="hero-card hero-photo-card" aria-label="Quem atende e horário de funcionamento da clínica">
        <figure class="hero-photo">
          <picture><source srcset="/bruna-rafaela-vieira-rocha.webp" type="image/webp"><img src="/bruna-rafaela-vieira-rocha.jpg" width="800" height="1000" alt="Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168, sentada em uma poltrona" fetchpriority="high" decoding="async"></picture>
          <figcaption><strong>Bruna Rafaela Vieira Rocha</strong><span>Psicóloga · CRP 04/87168</span></figcaption>
        </figure>
        <div class="hero-hours">
          <span>Horário de funcionamento</span>
          <strong>Dias úteis, das 8h às 19h</strong>
          <small>Horário de Brasília · atendimento online</small>
        </div>
      </aside>
    </div>

    <section class="section-clean entry-choices" aria-label="Formas de contratação">
      <p class="eyebrow">Agendar</p><h2>Consulta avulsa ou plano de créditos</h2>
      <div class="grid entry-choice-grid">
        <article class="card entry-choice">
          <h3>Consulta avulsa</h3>
          <p class="muted">Marque uma consulta sem contratar plano. Primeira consulta: <strong>${money(pub.prices.first)}</strong>. Demais consultas: <strong>${money(pub.prices.follow)}</strong> cada (${money(pub.prices.deposit)} ao agendar + ${money(pub.prices.deposit)} antes da sessão).</p>
          <button class="btn primary" data-nav="booking" data-booking-mode="avulsa">Agendar consulta avulsa</button>
        </article>
        <article class="card entry-choice">
          <h3>Plano de créditos <span class="muted small">(opcional)</span></h3>
          <p class="muted">Para quem já sabe que quer continuidade. Sem mensalidade: você compra créditos de consulta e usa ao agendar, dentro da validade de cada plano.</p>
          <button class="btn" data-nav="booking" data-booking-mode="planos">Ver planos de créditos</button>
        </article>
      </div>
      <p class="muted small">Valores conferidos antes de qualquer pagamento.</p>
    </section>

    ${testProductCardHtml()}
    <ul class="trust-band" aria-label="Informações do atendimento">
      <li><strong>Somente online</strong><span>sessões de 50 minutos</span></li>
      <li><strong>Sigilo profissional</strong><span>anotações só com a psicóloga</span></li>
      <li><strong>Profissional identificada</strong><span>Bruna Rafaela Vieira Rocha · CRP 04/87168</span></li>
      <li><strong>Pagamento online</strong><span>via Mercado Pago, com confirmação automática</span></li>
    </ul>
    <section class="section-clean home-services">
      <div class="section-head"><div><p class="eyebrow">Atendimentos</p><h2>Como podemos ajudar</h2></div>
      <button class="btn" data-nav="services">Detalhes</button></div>
      <div class="grid service-grid">
        ${pub.services.map(x => `<article class="card service-card"><h3>${x}</h3><p class="muted">${SERVICE_INFO[x] || ''}</p><button class="link-btn" data-service="${x}">Agendar ${x.toLowerCase()} →</button></article>`).join('')}
      </div>
    </section>

    <section class="section-clean home-steps">
      <p class="eyebrow">Como funciona</p><h2>Em três passos</h2>
      <ol class="steps-grid">
        <li class="card step-card"><span class="step-num">1</span><h3>Escolha</h3><p class="muted">Atendimento, data e horário que cabem na sua rotina.</p></li>
        <li class="card step-card"><span class="step-num">2</span><h3>Confirme</h3><p class="muted">O horário fica reservado enquanto você conclui o pagamento online.</p></li>
        <li class="card step-card"><span class="step-num">3</span><h3>Participe</h3><p class="muted">Você recebe o link da sessão e entra de um lugar reservado.</p></li>
      </ol>
    </section>

    <section class="section-clean who-band">
      <figure class="who-photo">
        <picture><source srcset="/bruna-psicologia.webp" type="image/webp"><img src="/bruna-psicologia.jpg" width="640" height="800" alt="Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168" loading="lazy" decoding="async"></picture>
      </figure>
      <div class="who-copy">
        <p class="eyebrow">Quem atende</p>
        <h2>Bruna Rafaela Vieira Rocha</h2>
        <p class="muted">Psicóloga · CRP 04/87168 · atendimentos online de terapia, ansiedade, depressão e infantil.</p>
      </div>
      <button class="btn primary" data-nav="booking">Quero agendar agora</button>
    </section>

    <section class="section-clean home-faq">
      <p class="eyebrow">Dúvidas frequentes</p><h2>Antes de agendar</h2>
      <div class="faq">
        <details><summary>A sessão é mesmo online?</summary><p>Sim. Todas as sessões acontecem por vídeo, com duração de 50 minutos. O link é enviado entre 24h e 2h antes do horário.</p></details>
        <details><summary>Preciso saber exatamente o que tenho?</summary><p>Não. Se não se identificar com um tema específico, escolha “Terapia”. A avaliação é feita individualmente, durante o atendimento.</p></details>
        <details><summary>Como funcionam valores e planos?</summary><p>Os valores aparecem em <button type="button" class="link-btn" data-nav="booking">Agendar</button>, de forma clara antes de qualquer pagamento. Planos funcionam como créditos de consulta, sem mensalidade.</p></details>
        <details><summary>Como é o atendimento infantil online?</summary><p>Os responsáveis participam desde o primeiro contato e combinam com a psicóloga como serão as sessões, conforme a idade da criança.</p></details>
        <details><summary>Minhas informações ficam sigilosas?</summary><p>Sim. O atendimento segue o sigilo profissional da psicologia. Anotações clínicas ficam somente com a psicóloga responsável; a administração não acessa conteúdo clínico. Detalhes nos <button type="button" class="link-btn" data-nav="terms">Termos e privacidade</button>.</p></details>
        <details><summary>E se eu precisar cancelar?</summary><p>Você pode cancelar pela sua área. As regras de reembolso estão resumidas em Agendar e completas nos <button type="button" class="link-btn" data-nav="terms">Termos</button>.</p></details>
      </div>
    </section>`;
    bindServiceShortcuts();
    hydrateTestProductCards();
  },
  services() {
    app.innerHTML = `<div class="page-head"><p class="eyebrow">Atendimentos</p><h1>Escolha por onde começar</h1>
    <p class="lead">Somente online · 50 minutos · dias úteis, das 8h às 19h, horário de Brasília.</p></div>
    <div class="grid service-grid">${pub.services.map(x => `<article class="card service-card"><h2>${x}</h2><p class="muted">${SERVICE_INFO[x] || ''}</p><button class="btn primary" data-service="${x}">Agendar ${x.toLowerCase()}</button></article>`).join('')}</div>
    <p class="who-line">Quem atende: <strong>Bruna Rafaela Vieira Rocha</strong>, psicóloga · CRP 04/87168.</p>`;
    bindServiceShortcuts();
  },
  plans() {
    // Equipe pura não contrata pelo site público: painel, sem prender o voltar.
    if (isStaff() && !isClientUi()) return navigateToView('dashboard', { replaceHash: true });
    // Link antigo (#contratacao/#planos): cai em Agendar, já nos planos.
    bookingEntryMode = 'planos';
    if (location.hash !== '#agendar') history.replaceState(null, '', '#agendar');
    return views.booking();
  },
  terms() { app.innerHTML = `<h1>Termos e privacidade</h1>${termsHtml()}`; },
  booking() { if (isClientUi()) { bookingEntryRequested = true; return navigateToView('clientArea'); } if (isStaff()) return navigateToView('dashboard', { replaceHash: true }); return guestBooking(); },
  login() { authForm(false); },
  forgot() { forgotForm(); },
  register() { authForm(true); },
  activate() { activateForm(); },
  profile(showPasswordForm = false, clientContext = false) {
    if (!me) return views.login();
    const roleLabel = roleLabelUi();
    const clientProfile = clientContext || isPureClientUi() || isCompanyUi();
    app.innerHTML = (clientProfile ? `<div class="client-area client-profile">
    <div class="client-area-head"><p class="eyebrow">Minha conta</p><h1>Perfil e senha</h1>
    <p class="muted">Seus dados de acesso na PSI Social.</p>
    <div class="row-actions"><button type="button" class="btn" data-nav="${isCompanyUi() ? 'companyArea' : 'clientArea'}">← Voltar à minha área</button><button type="button" class="btn" data-nav="logout">Sair</button></div></div>`
    : `<div class="ux-shell ux-profile">
    ${uxSideNav({ label: 'Minha conta', items: [
      ['dashboard', 'Painel da equipe', '⌂', { nav: 'dashboard' }],
      ['profile', 'Minha conta', '◉', { active: true, onclick: "void(0)" }],
      ['logout', 'Sair', '↩', { nav: 'logout' }],
    ], foot: 'Quem atende: <strong>Bruna Rafaela Vieira Rocha</strong>, psicóloga · CRP 04/87168' })}
    <div class="ux-main">
    <div class="ux-page-head"><p class="eyebrow">Minha conta</p><h1>Perfil e senha</h1>
    <p class="muted">Seus dados de acesso. Para consultas, pagamentos e agenda, use o Painel.</p></div>`) + `
    <section class="card account-card">
      ${me.mustChangePassword ? '<p class="error" role="alert">Senha inicial definida pelo administrador: troque sua senha agora para liberar o restante do sistema.</p>' : ''}
      <h2>${esc(me.name)}</h2>
      <p class="muted">${esc(me.email)} · ${esc(roleLabel)}</p>
      <h2>Trocar senha</h2>
      <p class="muted small">Use pelo menos 10 caracteres, com letra e número. Ao trocar, as sessões em outros aparelhos serão encerradas.</p>
      ${showPasswordForm || me.mustChangePassword ? `<form id="changePasswordForm" autocomplete="off">
        <p class="muted small"><strong>Passo 1:</strong> informe a senha atual e solicite o código. <strong>Passo 2:</strong> digite o código recebido em <strong>${esc(me.email)}</strong> (válido por <strong>2 minutos</strong>, uso único), a nova senha e confirme. Sem código válido, a senha não é trocada.</p>
        <label>Senha atual<input name="currentPassword" type="password" required autocomplete="current-password"></label>
        <div class="form-actions"><button class="btn" type="button" id="requestPasswordCode">Enviar código para meu e-mail</button>
        <span class="muted small" id="passwordCodeStatus" role="status"></span></div>
        <div class="password-code-box">
          <label>Código recebido por e-mail<input name="verificationCode" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="000000"></label>
          <p class="muted small">Expirou ou não chegou? Solicite um novo código — o anterior deixa de valer.</p>
        </div>
        <label>Nova senha<input name="newPassword" type="password" required minlength="10" autocomplete="new-password"></label>
        <label>Confirmar nova senha<input name="confirmPassword" type="password" required minlength="10" autocomplete="new-password"></label>
        <p class="error" id="changePasswordError" role="alert"></p>
        <p class="ok" id="changePasswordSuccess" role="status"></p>
        <div class="form-actions"><button class="btn primary" type="submit">Validar código e alterar senha</button>
        ${me.mustChangePassword ? '' : `<button class="btn" type="button" onclick="viewsProfile(false, ${clientProfile})">Cancelar</button>`}</div>
      </form>` : `<p><button class="btn primary" type="button" onclick="viewsProfile(true, ${clientProfile})">Trocar senha</button></p>`}
    </section><div id="clientCompanyProfile"></div>${clientProfile ? '</div>' : '</div></div>'}`;
    if (isPureClientUi()) loadClientCompanyProfile();
    document.getElementById('requestPasswordCode')?.addEventListener('click', async (e) => {
      const form = document.getElementById('changePasswordForm');
      const errorEl = document.getElementById('changePasswordError');
      const successEl = document.getElementById('changePasswordSuccess');
      const statusEl = document.getElementById('passwordCodeStatus');
      errorEl.textContent = ''; successEl.textContent = '';
      const currentPassword = form.elements.currentPassword.value;
      if (!currentPassword) { errorEl.textContent = 'Informe a senha atual antes de solicitar o código.'; form.elements.currentPassword.focus(); return; }
      e.currentTarget.disabled = true;
      statusEl.textContent = 'Enviando código…';
      try {
        const out = await api('/api/auth/change-password/code', { method: 'POST', body: JSON.stringify({ currentPassword }) });
        statusEl.textContent = out.message || 'Código enviado. Ele vale por 2 minutos.';
        form.elements.verificationCode.focus();
      } catch (err) { statusEl.textContent = ''; errorEl.textContent = err.message; }
      finally { e.currentTarget.disabled = false; }
    });
    document.getElementById('changePasswordForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const data = Object.fromEntries(new FormData(form).entries());
      const errorEl = document.getElementById('changePasswordError');
      const successEl = document.getElementById('changePasswordSuccess');
      errorEl.textContent = ''; successEl.textContent = '';
      if (data.newPassword !== data.confirmPassword) { errorEl.textContent = 'A confirmação não confere com a nova senha.'; return; }
      if (data.newPassword.length < 10 || !/[A-Za-zÀ-ÿ]/.test(data.newPassword) || !/\d/.test(data.newPassword)) {
        errorEl.textContent = 'A nova senha deve ter pelo menos 10 caracteres, com letra e número.'; return;
      }
      if (data.newPassword === data.currentPassword) { errorEl.textContent = 'A nova senha deve ser diferente da senha atual.'; return; }
      if (!/^\d{6}$/.test(String(data.verificationCode || '').trim())) { errorEl.textContent = 'Solicite e informe o código de 6 dígitos enviado ao seu e-mail. Sem ele, a senha não é trocada.'; return; }
      try {
        const out = await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify(data) });
        me.mustChangePassword = false;
        form.reset();
        successEl.textContent = out.message || 'Senha alterada com sucesso.';
        toast('Senha alterada com sucesso.');
      } catch (err) { errorEl.textContent = err.message; }
    });
  },
  clientProfile() { return views.profile(false, true); },
  async clientArea() {
    if (!me) return views.login();
    if (me.mustChangePassword) return views.profile();
    if (isCompanyUi()) return navigateToView('companyArea', { replaceHash: true });
    if (!isClientUi()) return navigateToView('dashboard', { replaceHash: true });
    return clientDashboard();
  },
  async dashboard(panelTab = null) {
    if (!me) return views.login();
    if (me.mustChangePassword) return views.profile();
    if (isCompanyUi()) return navigateToView('companyArea', { replaceHash: true });
    if (!isStaff()) return clientDashboard();
    if (isPsychologistOnlyUi()) {
      const tab = ['pacientes-manuais', 'manual', 'clientes', 'clients'].includes(panelTab) ? 'clients'
        : ['notificacoes', 'notifications'].includes(panelTab) ? 'notifications' : 'agenda';
      return psychologistDashboard(tab);
    }
    const slugToTab = { 'visao-geral': 'overview', agenda: 'appointments', clientes: 'clients', 'pacientes-manuais': 'clients', 'minha-agenda': 'psychAgenda', empresas: 'companies', notificacoes: 'notifications', financeiro: 'finance', equipe: 'team', marketing: 'marketing', configuracoes: 'settings', auditoria: 'audit', whatsapp: 'whatsapp' };
    return adminDashboard(slugToTab[panelTab] || panelTab || 'overview');
  },
};
function bindServiceShortcuts() {
  document.querySelectorAll('[data-service]').forEach(b => b.addEventListener('click', () => {
    selectedService = b.dataset.service;
    bookingEntryMode = 'avulsa';
    if (isClientUi()) navigateToView('booking', { focusHeading: true }); else if (isStaff() && !panelMode) openStaffPanel(); else if (me) navigateToView('dashboard', { focusHeading: true }); else navigateToView('booking', { focusHeading: true });
    window.scrollTo({ top: 0 });
  }));
}

/* ---------- Agendamento sem cadastro (fluxo exato) ----------
   Quero agendar agora -> tipo de sessão -> dia -> hora ->
   Finalizar abre modal de cadastro rápido na mesma tela ->
   pré-pagamento -> Continuar pagamento cria conta pendente,
   agendamento com trava de 10 minutos e checkout Mercado Pago.
   Fechar modal/pré-pagamento ou erro preserva todas as escolhas. */
const guestBookingState = (() => {
  let saved = {};
  try { saved = JSON.parse(sessionStorage.getItem('psiGuestBooking') || '{}'); } catch (_) {}
  return {
    service: saved.service || selectedService || 'Terapia',
    psychologistId: saved.psychologistId || '',
    date: saved.date || '', slot: saved.slot || '', secondSlot: saved.secondSlot || '',
    month: saved.month || '', mode: saved.mode || '', name: '', email: '', phone: '', termsAccepted: false,
  };
})();
function saveGuestBookingChoices() {
  try {
    sessionStorage.setItem('psiGuestBooking', JSON.stringify({
      service: guestBookingState.service, psychologistId: guestBookingState.psychologistId,
      date: guestBookingState.date, slot: guestBookingState.slot, secondSlot: guestBookingState.secondSlot, month: guestBookingState.month, mode: guestBookingState.mode,
    }));
  } catch (_) {}
}
function rememberPendingBooking() {
  saveGuestBookingChoices();
  try { sessionStorage.setItem('psi_pending_booking', JSON.stringify({
    service: guestBookingState.service, psychologistId: guestBookingState.psychologistId,
    date: guestBookingState.date, slot: guestBookingState.slot, secondSlot: guestBookingState.secondSlot, month: guestBookingState.month, mode: guestBookingState.mode,
  })); } catch (_) {}
}
function consumePendingBooking() {
  try { const v=JSON.parse(sessionStorage.getItem('psi_pending_booking')||'null'); sessionStorage.removeItem('psi_pending_booking'); return v; } catch(_){ return null; }
}
let pendingBookingRestore = null;
function validCpfClient(value) {
  const cpf = String(value || '').replace(/\D/g, '');
  if (cpf.length !== 11 || /^(\d)\1+$/.test(cpf)) return false;
  for (const size of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += Number(cpf[i]) * (size + 1 - i);
    const digit = ((sum * 10) % 11) % 10;
    if (digit !== Number(cpf[size])) return false;
  }
  return true;
}
function maskCpfClient(value) {
  const d = String(value || '').replace(/\D/g, '').slice(0, 11);
  return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
}
function maskPhoneClient(value) {
  let d = String(value || '').replace(/\D/g, '');
  if (d.startsWith('55') && d.length > 11) d = d.slice(2);
  d = d.slice(0, 11);
  if (d.length > 6) return `(${d.slice(0, 2)}) ${d.slice(2, d.length - 4)}-${d.slice(-4)}`;
  if (d.length > 2) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  return d;
}
async function guestBooking() {
  if (pub.bookingOpen === false) {
    app.innerHTML = `<section class="guest-booking"><div class="page-head guest-booking-head">
      <p class="eyebrow">Agendar</p><h1>Agendamentos temporariamente fechados</h1>
      <p class="lead">A clínica pausou novos agendamentos pelo site neste momento. Fale pelo WhatsApp ${CLINIC_WHATSAPP_DISPLAY} para saber quando a agenda reabre.</p>
      <p class="who-line">Quem atende: <strong>Bruna Rafaela Vieira Rocha</strong>, psicóloga · CRP 04/87168.</p>
      ${whatsappLinkHtml()}</div></section>`;
    return;
  }
  const psychologists = pub.psychologists || [];
  if (!psychologists.some(x => x.id === guestBookingState.psychologistId)) guestBookingState.psychologistId = psychologists[0]?.id || '';
  if (guestBookingState.slot && new Date(guestBookingState.slot) <= new Date()) { guestBookingState.slot = ''; guestBookingState.secondSlot = ''; }
  if (guestBookingState.secondSlot && (!guestBookingState.slot || dayKey(guestBookingState.secondSlot) !== packageSecondDayKey(guestBookingState.slot))) guestBookingState.secondSlot = '';
  const psych = psychologists.find(x => x.id === guestBookingState.psychologistId) || psychologists[0] || pub.psychologist;
  const bookingWindow = pub.bookingWindow || { minDate: new Date().toISOString().slice(0, 10), maxDate: '9999-12-31' };
  if (!['avulsa', 'quinzenal'].includes(bookingEntryMode)) {
    // Primeira etapa do Agendar: avulsa ou plano de créditos.
    app.innerHTML = `<section class="guest-booking" aria-label="Agendar consulta">
      <div class="page-head guest-booking-head">
        <p class="eyebrow">Agendar</p>
        <h1>${bookingEntryMode === 'planos' ? 'Planos de créditos' : 'Como você quer agendar?'}</h1>
        <p class="lead">${bookingEntryMode === 'planos' ? 'Escolha um plano para revisar o resumo antes de pagar. Sem mensalidade.' : 'Consulta avulsa, pacote quinzenal ou plano de créditos — você decide. Plano não é obrigatório.'}</p>
        <p class="who-line">Quem atende: <strong>${esc(psych.name || 'Bruna Rafaela Vieira Rocha')}</strong>, psicóloga · ${esc(psych.crp || 'CRP 04/87168')} · sessão online de 50 minutos.</p>
        <p class="muted small">Já é cliente? <button type="button" class="link-btn" data-nav="login">Entrar na minha conta</button></p>
      </div>
      ${bookingChoiceHtml(bookingEntryMode)}
      ${bookingEntryMode === 'planos' ? `<section class="section-clean booking-plans">${planCardsHtml()}
        <section class="card whatsapp-contact" aria-label="Contato pelo WhatsApp">
          <div><h2>Dúvidas sobre agendamento?</h2><p class="muted">Fale com a clínica pelo WhatsApp ${CLINIC_WHATSAPP_DISPLAY}. Atendimento com Bruna Rafaela Vieira Rocha, psicóloga · CRP 04/87168.</p></div>
          ${whatsappLinkHtml()}
        </section></section>` : ''}
    </section>`;
    document.querySelectorAll('[data-booking-choice]').forEach(btn => btn.addEventListener('click', () => {
      bookingEntryMode = btn.dataset.bookingChoice;
      guestBookingState.mode = bookingEntryMode;
      saveGuestBookingChoices();
      guestBooking();
      window.scrollTo({ top: 0 });
    }));
    return;
  }
  if (!guestBookingState.month) guestBookingState.month = bookingWindow.minDate.slice(0, 7);
  if (!guestBookingState.date || guestBookingState.date < bookingWindow.minDate) guestBookingState.date = bookingWindow.minDate;
  app.innerHTML = `<section class="guest-booking" aria-label="Agendar consulta">
    <div class="page-head guest-booking-head">
      <p class="eyebrow">Agendar · ${bookingEntryMode === 'quinzenal' ? 'Pacote quinzenal' : 'Consulta avulsa'}</p>
      <h1>Escolha tipo, dia e hora</h1>
      <p><button type="button" class="link-btn" id="guestChangeMode">← Trocar forma de agendamento</button></p>
      <p class="lead">Sem criar senha agora. Só no final pedimos nome, e-mail e telefone, na mesma tela.</p>
      <p class="who-line">Quem atende: <strong>${esc(psych.name || 'Bruna Rafaela Vieira Rocha')}</strong>, psicóloga · ${esc(psych.crp || 'CRP 04/87168')} · sessão online de 50 minutos.</p>
      <p class="muted small">Já é cliente? <button type="button" class="link-btn" data-nav="login">Entrar na minha conta</button></p>
    </div>
    <ol class="guest-steps" aria-label="Etapas do agendamento">
      <li class="active"><span>1</span> Tipo de sessão</li>
      <li><span>2</span> Dia</li>
      <li><span>3</span> Hora</li>
      <li><span>4</span> Finalizar</li>
    </ol>
    <section class="card guest-step-card">
      <h2>1. Tipo de sessão</h2>
      <div class="guest-service-grid" role="group" aria-label="Tipo de sessão">
        ${(pub.services || []).map(service => `<button type="button" class="guest-choice ${guestBookingState.service === service ? 'selected' : ''}" aria-pressed="${guestBookingState.service === service}" data-guest-service="${esc(service)}"><strong>${esc(service)}</strong><span>${esc(SERVICE_INFO[service] || '')}</span></button>`).join('')}
      </div>
      ${bookingEntryMode === 'quinzenal'
        ? `<p class="muted small">Pacote quinzenal: 2 consultas por ${money(biweeklyPackageInfo().price)}, pagas de uma vez. Escolha a primeira data e horário e depois o horário da segunda consulta, 15 dias depois.</p>`
        : `<p class="muted small">Consulta avulsa: primeira ${money(pub.prices.first)}; demais ${money(pub.prices.follow)} (${money(pub.prices.deposit)} ao agendar + ${money(pub.prices.deposit)} antes). Plano de créditos é opcional: toque em “Trocar” acima para ver os planos.</p>`}
    </section>
    <section class="card guest-step-card">
      <h2>2. Dia</h2>
      <div class="guest-calendar-head">
        <button type="button" class="btn guest-month-btn" id="guestPrevMonth" aria-label="Mês anterior">‹</button>
        <strong id="guestMonthLabel">Carregando…</strong>
        <button type="button" class="btn guest-month-btn" id="guestNextMonth" aria-label="Próximo mês">›</button>
      </div>
      <div class="guest-calendar-week" aria-hidden="true"><span>Dom</span><span>Seg</span><span>Ter</span><span>Qua</span><span>Qui</span><span>Sex</span><span>Sáb</span></div>
      <div class="guest-calendar" id="guestCalendar" aria-label="Calendário"></div>
      <div class="day-times-bar">
        <p class="day-times-selected" id="guestDayStatus" role="status"></p>
        <button type="button" class="btn primary" id="guestShowTimes">Ver horários do dia</button>
      </div>
    </section>
    <section class="card guest-step-card" id="guestTimesCard" hidden>
      <h2 id="guestTimesTitle">3. Hora</h2>
      <p class="muted small">Horário de Brasília. Só horários <strong>livres</strong> podem ser marcados; ocupados e indisponíveis aparecem desativados. A pré-marcação segura o horário por 10 minutos enquanto o pagamento é concluído.</p>
      <div class="guest-times" id="guestTimes" aria-label="Horários do dia"></div>
    </section>
    <section class="card guest-step-card" id="guestSecondCard" hidden>
      <h2 id="guestSecondTitle">4. Horário da segunda consulta</h2>
      <p class="muted small">A segunda consulta do pacote é <strong>15 dias depois</strong> da primeira. Escolha um horário livre nesse dia — não precisa ser o mesmo horário.</p>
      <div class="guest-times" id="guestSecondTimes" aria-label="Horários da segunda consulta"></div>
    </section>
    <div class="guest-booking-footer">
      <div class="guest-booking-summary" id="guestBookingSummary" role="status"></div>
      <button type="button" class="btn primary btn-lg" id="guestFinish" disabled>Finalizar</button>
    </div>
  </section>`;
  const monthLabel = document.getElementById('guestMonthLabel');
  const calendarEl = document.getElementById('guestCalendar');
  const timesEl = document.getElementById('guestTimes');
  const summaryEl = document.getElementById('guestBookingSummary');
  const finishBtn = document.getElementById('guestFinish');
  const dayStatus = document.getElementById('guestDayStatus');
  const showTimesBtn = document.getElementById('guestShowTimes');
  const timesCard = document.getElementById('guestTimesCard');
  let timesOpen = Boolean(guestBookingState.slot);
  let guestMonthSeq = 0; let guestDaySeq = 0;
  const longDate = (key) => { const [y, m, d] = key.split('-').map(Number); return capFirst(new Date(Date.UTC(y, m - 1, d, 15)).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })); };
  const renderDayBar = () => {
    const inMonth = guestBookingState.date && guestBookingState.date.slice(0, 7) === guestBookingState.month;
    dayStatus.innerHTML = guestBookingState.date
      ? `Dia escolhido: <strong>${esc(longDate(guestBookingState.date))}</strong>${inMonth ? '' : ' (em outro mês — volte as setas ou escolha um dia deste mês)'}`
      : 'Escolha um dia no calendário.';
    showTimesBtn.disabled = !guestBookingState.date || !inMonth;
    showTimesBtn.textContent = timesOpen ? 'Atualizar horários do dia' : 'Ver horários do dia';
  };
  const monthName = (monthKey) => {
    const [y, m] = monthKey.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  };
  const shiftMonth = (delta) => {
    const [y, m] = guestBookingState.month.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    guestBookingState.month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    saveGuestBookingChoices();
  };
  const renderSummary = () => {
    const packageReady = bookingEntryMode !== 'quinzenal' || Boolean(guestBookingState.secondSlot);
    const ready = Boolean(guestBookingState.service && guestBookingState.date && guestBookingState.slot && packageReady);
    summaryEl.innerHTML = ready
      ? bookingEntryMode === 'quinzenal'
        ? `<strong>Pacote quinzenal · ${esc(guestBookingState.service)}</strong><span>1ª: ${esc(fmtDayLong(guestBookingState.slot))} às ${esc(fmtTime(guestBookingState.slot))} · 2ª: ${esc(fmtDayLong(guestBookingState.secondSlot))} às ${esc(fmtTime(guestBookingState.secondSlot))} · ${money(biweeklyPackageInfo().price)} de uma vez</span>`
        : `<strong>${esc(guestBookingState.service)}</strong><span>${esc(fmtDayLong(guestBookingState.slot))} às ${esc(fmtTime(guestBookingState.slot))}</span>`
      : bookingEntryMode === 'quinzenal' && guestBookingState.slot && !guestBookingState.secondSlot
        ? `<strong>1ª consulta: ${esc(fmtDayLong(guestBookingState.slot))} às ${esc(fmtTime(guestBookingState.slot))}</strong><span>Agora escolha o horário da 2ª consulta, em ${esc(packageSecondDayLong(guestBookingState.slot))}.</span>`
      : guestBookingState.date && !timesOpen
        ? `<strong>${esc(guestBookingState.service)} · ${esc(longDate(guestBookingState.date))}</strong><span>Toque em “Ver horários do dia”.</span>`
        : '<strong>Escolha tipo, dia e hora</strong><span>Depois toque em Finalizar.</span>';
    finishBtn.disabled = !ready;
  };
  async function renderTimes() {
    timesCard.hidden = false;
    document.getElementById('guestTimesTitle').textContent = `3. Horários de ${longDate(guestBookingState.date)}`;
    timesEl.innerHTML = '<p class="muted">Carregando horários…</p>';
    const seq = ++guestDaySeq; const reqDate = guestBookingState.date; const reqPsych = guestBookingState.psychologistId;
    try {
      const out = await api(`/api/availability/day?date=${encodeURIComponent(reqDate)}&psychologistId=${encodeURIComponent(guestBookingState.psychologistId || '')}`);
      if (seq !== guestDaySeq || reqDate !== guestBookingState.date || reqPsych !== guestBookingState.psychologistId || !timesEl.isConnected) return;
      const slots = out.slots || [];
      if (guestBookingState.slot && !slots.includes(guestBookingState.slot)) { guestBookingState.slot = ''; guestBookingState.secondSlot = ''; saveGuestBookingChoices(); }
      const schedule = (out.schedule && out.schedule.length)
        ? out.schedule
        : [8, 9, 10, 11, 14, 15, 16, 17, 18].map(h => ({ slot: '', hour: h, status: 'indisponivel' }));
      const label = { livre: 'Livre', ocupado: 'Ocupado', indisponivel: 'Indisponível' };
      const cell = (item) => {
        const free = item.status === 'livre';
        const selected = free && guestBookingState.slot === item.slot;
        return `<button type="button" class="day-slot ${item.status} ${selected ? 'selected' : ''}" ${free ? `data-guest-slot="${esc(item.slot)}"` : 'disabled'} aria-pressed="${selected}" aria-label="${item.hour} horas, ${label[item.status]}"><strong>${esc(fmtTime(item.slot) || `${item.hour}:00`)}</strong><span>${label[item.status]}</span></button>`;
      };
      const freeCount = schedule.filter(x => x.status === 'livre').length;
      timesEl.innerHTML = `<p class="day-slot-legend"><span class="dot livre"></span> Livre <span class="dot ocupado"></span> Ocupado <span class="dot indisponivel"></span> Indisponível</p>
        <section class="day-period"><p class="time-label">Manhã</p><div class="day-slot-grid">${schedule.filter(x => x.hour < 12).map(cell).join('')}</div></section>
        <section class="day-period"><p class="time-label">Tarde</p><div class="day-slot-grid">${schedule.filter(x => x.hour >= 12).map(cell).join('')}</div></section>
        ${freeCount ? '' : `<p class="muted">${out.reason === 'closed' || out.reason === 'holiday' ? 'A clínica está fechada neste dia.' : out.reason === 'weekend' ? 'Sem atendimento em fim de semana.' : 'Nenhum horário livre neste dia.'}${out.nextAvailableDate ? ` Próximo dia com horário livre: <strong>${esc(out.nextAvailableDate.split('-').reverse().join('/'))}</strong> — escolha no calendário.` : ''}</p>`}`;
      timesEl.querySelectorAll('[data-guest-slot]').forEach(btn => btn.addEventListener('click', () => {
        if (guestBookingState.slot !== btn.dataset.guestSlot) guestBookingState.secondSlot = '';
        guestBookingState.slot = btn.dataset.guestSlot;
        saveGuestBookingChoices();
        timesEl.querySelectorAll('[data-guest-slot]').forEach(x => {
          x.classList.toggle('selected', x === btn);
          x.setAttribute('aria-pressed', String(x === btn));
        });
        renderSummary();
        renderSecondTimes();
      }));
    } catch (err) {
      if (seq !== guestDaySeq || !timesEl.isConnected) return;
      timesEl.innerHTML = `<p class="error" role="alert">${esc(err.message)}</p><button type="button" class="btn" id="guestRetryTimes">Tentar novamente</button>`;
      document.getElementById('guestRetryTimes')?.addEventListener('click', renderTimes);
    }
    renderSummary();
  }
  let guestSecondSeq = 0;
  async function renderSecondTimes() {
    const card = document.getElementById('guestSecondCard');
    const box = document.getElementById('guestSecondTimes');
    if (!card || !box) return;
    if (bookingEntryMode !== 'quinzenal' || !guestBookingState.slot) { card.hidden = true; return; }
    card.hidden = false;
    const secondDay = packageSecondDayKey(guestBookingState.slot);
    document.getElementById('guestSecondTitle').textContent = `4. Segunda consulta — ${packageSecondDayLong(guestBookingState.slot)}`;
    box.innerHTML = '<p class="muted">Carregando horários…</p>';
    const seq = ++guestSecondSeq; const reqPsych = guestBookingState.psychologistId;
    try {
      const out = await api(`/api/availability/day?date=${encodeURIComponent(secondDay)}&psychologistId=${encodeURIComponent(reqPsych || '')}`);
      if (seq !== guestSecondSeq || !box.isConnected || packageSecondDayKey(guestBookingState.slot) !== secondDay) return;
      const slots = out.slots || [];
      if (guestBookingState.secondSlot && !slots.includes(guestBookingState.secondSlot)) { guestBookingState.secondSlot = ''; saveGuestBookingChoices(); }
      const schedule = (out.schedule && out.schedule.length) ? out.schedule
        : [8, 9, 10, 11, 14, 15, 16, 17, 18].map(h => ({ slot: '', hour: h, status: 'indisponivel' }));
      box.innerHTML = daySlotGridHtml(schedule, guestBookingState.secondSlot, 'data-guest-second-slot')
        + (slots.length ? '' : `<p class="muted">Nenhum horário livre em ${esc(packageSecondDayLong(guestBookingState.slot))}. Escolha outra data para a primeira consulta.</p>`);
      box.querySelectorAll('[data-guest-second-slot]').forEach(btn => btn.addEventListener('click', () => {
        guestBookingState.secondSlot = btn.dataset.guestSecondSlot;
        saveGuestBookingChoices();
        box.querySelectorAll('[data-guest-second-slot]').forEach(x => {
          x.classList.toggle('selected', x === btn);
          x.setAttribute('aria-pressed', String(x === btn));
        });
        renderSummary();
      }));
    } catch (err) {
      if (seq !== guestSecondSeq || !box.isConnected) return;
      box.innerHTML = `<p class="error" role="alert">${esc(err.message)}</p><button type="button" class="btn" id="guestRetrySecond">Tentar novamente</button>`;
      document.getElementById('guestRetrySecond')?.addEventListener('click', renderSecondTimes);
    }
    renderSummary();
  }
  async function renderCalendar() {
    monthLabel.textContent = capFirst(monthName(guestBookingState.month));
    document.getElementById('guestPrevMonth').disabled = guestBookingState.month <= bookingWindow.minDate.slice(0, 7);
    document.getElementById('guestNextMonth').disabled = guestBookingState.month >= bookingWindow.maxDate.slice(0, 7);
    calendarEl.innerHTML = '<p class="muted calendar-note">Carregando calendário…</p>';
    let days = {};
    const seq = ++guestMonthSeq; const reqMonth = guestBookingState.month; const reqPsych = guestBookingState.psychologistId;
    try {
      const out = await api(`/api/availability/month?month=${encodeURIComponent(reqMonth)}&psychologistId=${encodeURIComponent(guestBookingState.psychologistId || '')}`);
      if (seq !== guestMonthSeq || reqMonth !== guestBookingState.month || reqPsych !== guestBookingState.psychologistId || !calendarEl.isConnected) return;
      days = out.days || {};
    } catch (err) {
      if (seq !== guestMonthSeq || !calendarEl.isConnected) return;
      calendarEl.innerHTML = `<p class="error calendar-note" role="alert">${esc(err.message)}</p><button type="button" class="btn calendar-note" id="guestRetryCalendar">Tentar novamente</button>`;
      document.getElementById('guestRetryCalendar')?.addEventListener('click', renderCalendar);
      return;
    }
    const [year, month] = guestBookingState.month.split('-').map(Number);
    const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const reasonLabel = { closed: 'clínica fechada neste dia', holiday: 'feriado, clínica fechada', weekend: 'fim de semana, sem atendimento', full: 'sem horários livres', past: 'dia passado', beyond_horizon: 'fora do período de agendamento' };
    const monthHasSlots = Object.values(days).some(d => d && d.slots);
    let html = '<span class="guest-day blank" aria-hidden="true"></span>'.repeat(firstWeekday);
    for (let day = 1; day <= daysInMonth; day++) {
      const key = `${guestBookingState.month}-${String(day).padStart(2, '0')}`;
      const info = days[key] || { slots: 0, reason: 'full' };
      const disabled = key < bookingWindow.minDate || key > bookingWindow.maxDate || !info.slots;
      const selected = guestBookingState.date === key && !disabled;
      html += `<button type="button" class="guest-day ${selected ? 'selected' : ''} ${info.slots ? 'has-slots' : 'no-slots'}" data-guest-date="${key}" ${disabled ? 'disabled' : ''} aria-pressed="${selected}" aria-label="${day} de ${esc(monthName(guestBookingState.month))}${info.slots ? `, ${info.slots} horário(s) livre(s)` : `, ${reasonLabel[info.reason] || 'sem horários livres'}`}">${day}</button>`;
    }
    if (!monthHasSlots) html += `<p class="muted calendar-note" role="status">Nenhum horário livre em ${esc(monthName(guestBookingState.month))}. Use as setas para ver outro mês.</p>`;
    calendarEl.innerHTML = html;
    calendarEl.querySelectorAll('[data-guest-date]').forEach(btn => btn.addEventListener('click', () => {
      guestBookingState.date = btn.dataset.guestDate;
      guestBookingState.slot = '';
      guestBookingState.secondSlot = '';
      timesOpen = false;
      timesCard.hidden = true;
      saveGuestBookingChoices();
      calendarEl.querySelectorAll('[data-guest-date]').forEach(x => {
        x.classList.toggle('selected', x === btn);
        x.setAttribute('aria-pressed', String(x === btn));
      });
      renderDayBar();
      renderSummary();
    }));
    renderDayBar();
  }
  document.querySelectorAll('[data-guest-service]').forEach(btn => btn.addEventListener('click', () => {
    guestBookingState.service = btn.dataset.guestService;
    selectedService = guestBookingState.service;
    saveGuestBookingChoices();
    document.querySelectorAll('[data-guest-service]').forEach(x => {
      x.classList.toggle('selected', x === btn);
      x.setAttribute('aria-pressed', String(x === btn));
    });
    renderSummary();
  }));
  document.getElementById('guestPrevMonth').addEventListener('click', async () => { shiftMonth(-1); await renderCalendar(); });
  document.getElementById('guestNextMonth').addEventListener('click', async () => { shiftMonth(1); await renderCalendar(); });
  document.getElementById('guestChangeMode')?.addEventListener('click', () => { bookingEntryMode = null; guestBookingState.mode = ''; saveGuestBookingChoices(); guestBooking(); window.scrollTo({ top: 0 }); });
  showTimesBtn.addEventListener('click', async () => {
    timesOpen = true;
    renderDayBar();
    await renderTimes();
    timesCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  finishBtn.addEventListener('click', () => openGuestQuickRegisterModal());
  saveGuestBookingChoices();
  renderSummary();
  renderDayBar();
  await renderCalendar();
  if (timesOpen) await renderTimes();
  await renderSecondTimes();
}
function guestBookingPayload() {
  return {
    service: guestBookingState.service, slot: guestBookingState.slot,
    psychologistId: guestBookingState.psychologistId || undefined,
    name: guestBookingState.name.trim(),
    email: guestBookingState.email.trim(), phone: guestBookingState.phone.replace(/\D/g, ''),
    ...(bookingEntryMode === 'quinzenal' || guestBookingState.mode === 'quinzenal' ? { bookingPackage: biweeklyPackageInfo().id, secondSlot: guestBookingState.secondSlot } : {}),
    termsAccepted: guestBookingState.termsAccepted === true,
    verificationCode: guestBookingState.verificationCode || undefined,
  };
}
function openGuestQuickRegisterModal() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay action-modal-overlay guest-register-overlay'; overlay.dataset.historyModal = '1';
  overlay.innerHTML = `<div class="modal-card action-modal-card guest-register-card" role="dialog" aria-modal="true" aria-labelledby="guestRegisterTitle">
    <div class="action-modal-head">
      <div><p class="eyebrow">Cadastro rápido · sem senha agora</p><h2 id="guestRegisterTitle">Só seus dados de contato</h2></div>
    </div>
    <p class="guest-register-choice"><strong>${bookingEntryMode === 'quinzenal' ? `Pacote quinzenal · ${esc(guestBookingState.service)}` : esc(guestBookingState.service)}</strong><span>${bookingEntryMode === 'quinzenal' ? `1ª consulta: ${esc(fmtDate(guestBookingState.slot))} · 2ª consulta: ${esc(fmtDate(guestBookingState.secondSlot))} · ${money(biweeklyPackageInfo().price)} de uma vez` : esc(fmtDate(guestBookingState.slot))}</span><span>Psicóloga Bruna Rafaela Vieira Rocha · CRP 04/87168</span></p>
    <form id="guestQuickForm" novalidate>
      <div class="guest-register-scroll">
        <label>Nome completo<input name="name" required autocomplete="name" enterkeyhint="next" value="${esc(guestBookingState.name)}" placeholder="Seu nome completo"></label>
        <label>E-mail <span class="guest-label-hint">(confirmação e link da sessão chegam aqui)</span><input name="email" type="email" required inputmode="email" autocomplete="email" enterkeyhint="next" value="${esc(guestBookingState.email)}" placeholder="voce@exemplo.com"></label>
        <label>Telefone/WhatsApp<input name="phone" type="tel" required inputmode="tel" autocomplete="tel" enterkeyhint="done" value="${esc(maskPhoneClient(guestBookingState.phone))}" placeholder="(00) 00000-0000"></label>
        <label class="small check guest-terms"><input name="termsAccepted" type="checkbox" ${guestBookingState.termsAccepted ? 'checked' : ''}> Li e aceito os <button type="button" class="link-btn" data-guest-terms>Termos e a política de privacidade</button>.</label>
        <p class="error" id="guestQuickError" role="alert"></p>
        <div id="guestQuickActions"></div>
      </div>
      <div class="modal-actions guest-register-actions">
        <button type="button" class="btn" data-guest-close>Voltar</button>
        <button type="submit" class="btn primary" id="guestQuickSubmit">Ir para o pagamento</button>
      </div>
    </form>
  </div>`;
  const form = overlay.querySelector('#guestQuickForm');
  const errorEl = overlay.querySelector('#guestQuickError');
  const actionsEl = overlay.querySelector('#guestQuickActions');
  const submitBtn = overlay.querySelector('#guestQuickSubmit');
  const syncState = () => {
    guestBookingState.name = form.elements.name.value;
    guestBookingState.email = form.elements.email.value;
    guestBookingState.phone = form.elements.phone.value;
    guestBookingState.termsAccepted = form.elements.termsAccepted.checked;
    saveGuestBookingChoices();
  };
  form.addEventListener('input', (e) => {
    if (e.target.name === 'phone') e.target.value = maskPhoneClient(e.target.value);
    syncState();
  });
  overlay.querySelectorAll('[data-guest-close]').forEach(btn => btn.addEventListener('click', () => { syncState(); unmountModal(overlay); }));
  overlay.querySelector('[data-guest-terms]').addEventListener('click', () => { syncState(); openTermsModal(); });
  overlay._modalCloseAction = () => { syncState(); unmountModal(overlay); };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    syncState();
    errorEl.textContent = '';
    actionsEl.innerHTML = '';
    const payload = guestBookingPayload();
    if (payload.name.split(/\s+/).filter(Boolean).length < 2) { errorEl.textContent = 'Informe seu nome completo.'; form.elements.name.focus(); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) { errorEl.textContent = 'Informe um e-mail válido.'; form.elements.email.focus(); return; }
    if (![10, 11].includes(payload.phone.replace(/^55(?=\d{10,11}$)/, '').length)) { errorEl.textContent = 'Informe um telefone/WhatsApp válido com DDD.'; form.elements.phone.focus(); return; }
    if (!payload.termsAccepted) { errorEl.textContent = 'Aceite os Termos e a política de privacidade para continuar.'; form.elements.termsAccepted.focus(); return; }
    submitBtn.disabled = true;
    submitBtn.textContent = 'Conferindo…';
    try {
      const quote = await api('/api/public/booking/quote', { method: 'POST', body: JSON.stringify(payload) });
      unmountModal(overlay);
      showGuestPrepayment(quote);
    } catch (err) {
      errorEl.textContent = err.message;
      if (err.code === 'EMAIL_VERIFICATION_REQUIRED') {
        actionsEl.innerHTML = '<label>Código enviado ao seu e-mail<input name="verificationCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000"></label><p class="muted small">Confira também spam/lixo eletrônico. O código vale por 15 minutos.</p>';
        actionsEl.querySelector('[name="verificationCode"]').addEventListener('input', (ev) => { guestBookingState.verificationCode = ev.target.value.replace(/\D/g,'').slice(0,6); });
        submitBtn.textContent = 'Confirmar código e continuar';
        actionsEl.querySelector('[name="verificationCode"]').focus();
      } else if (err.code === 'ACCOUNT_EXISTS' || err.code === 'ACCOUNT_REVIEW') {
        actionsEl.innerHTML = '<button type="button" class="btn primary btn-block" data-guest-login>Entrar na minha conta</button><p class="muted small">Suas escolhas de tipo, dia e hora ficam guardadas.</p>';
        actionsEl.querySelector('[data-guest-login]').addEventListener('click', () => { syncState(); rememberPendingBooking(); unmountModal(overlay); navigateToView('login'); });
      } else if (err.code === 'SLOT_UNAVAILABLE') {
        actionsEl.innerHTML = '<button type="button" class="btn btn-block" data-guest-change-slot>Escolher outro horário</button>';
        actionsEl.querySelector('[data-guest-change-slot]').addEventListener('click', () => { syncState(); guestBookingState.slot = ''; guestBookingState.secondSlot = ''; saveGuestBookingChoices(); unmountModal(overlay); guestBooking(); });
      }
      submitBtn.disabled = false;
      submitBtn.textContent = 'Ir para o pagamento';
    }
  });
  form.addEventListener('focusin', (e) => {
    const field = e.target.closest('label') || e.target;
    setTimeout(() => field.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 250);
  });
  mountModal(overlay);
  // No celular não foca de cara: o teclado cobriria metade do cadastro
  // antes de a pessoa ver todos os campos.
  if (!window.matchMedia('(pointer: coarse)').matches) {
    setTimeout(() => form.elements.name.focus({ preventScroll: true }), 50);
  }
}
function showGuestPrepayment(quote) {
  const payload = guestBookingPayload();
  let createdInitPoint = '';
  showPaymentTransition(quote.summary, '', {
    preview: true,
    title: 'Revise antes de pagar',
    onClose: () => { saveGuestBookingChoices(); },
    onContinue: async () => {
      if (createdInitPoint) { location.href = createdInitPoint; return; }
      const out = await api('/api/public/booking/checkout', { method: 'POST', body: JSON.stringify(payload) });
      if (!document.getElementById('paymentTransition')) { createdInitPoint = out.initPoint || ''; return; }
      if (!out.initPoint) throw new Error('O horário ficou reservado, mas o checkout não abriu. Toque em Continuar pagamento novamente — não pague duas vezes.');
      createdInitPoint = out.initPoint;
      location.href = out.initPoint;
    },
  });
}

function authForm(isRegister) {
  const panelLogin = panelMode && !isRegister;
  app.innerHTML = `<section class="auth-shell"><div class="card auth-card">
  <p class="eyebrow">${panelLogin ? 'PSI Social · Painel da equipe' : 'PSI Social'}</p><h1>${isRegister ? 'Criar conta' : panelLogin ? 'Entrar no painel' : 'Entrar'}</h1>
  <p class="muted">${isRegister ? 'Crie sua conta para agendar. Leva menos de um minuto.' : panelLogin ? 'Acesso de administrador, psicóloga e funcionários.' : 'Acesse sua área para ver consultas e agendar.'}</p>
  ${panelLogin ? '<p><button type="button" class="link-btn" onclick="backToPublicSite()">← Voltar ao site público</button></p>' : ''}
  <form id="authForm">
    ${isRegister ? '<label>Nome completo<input name="name" required autocomplete="name" enterkeyhint="next"></label><label>Telefone/WhatsApp<input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="(00) 00000-0000"></label>' : ''}
    <label>E-mail<input name="email" type="email" required autocomplete="email" inputmode="email"></label>
    <label>Senha<input name="password" type="password" required minlength="10" autocomplete="${isRegister ? 'new-password' : 'current-password'}">${isRegister ? '<span class="muted small">Mínimo de 10 caracteres, com letra e número. Não reutilize a senha do seu e-mail.</span>' : ''}</label>
    ${isRegister ? '<label class="small check"><input type="checkbox" name="termsAccepted" required style="width:auto"> <span>Li e aceito os Termos e a política de privacidade.</span></label><p class="muted small"><button type="button" class="link-btn" data-open-terms>Ler os Termos e a privacidade (LGPD)</button></p>' : ''}
    <p class="error" id="authError" role="alert"></p>
    <button class="btn primary btn-block" id="authSubmit">${isRegister ? 'Criar conta' : 'Entrar'}</button>
    ${isRegister ? '' : '<p><button type="button" class="link-btn" data-nav="forgot">Esqueci minha senha</button></p>'}
    <p class="muted small">Recebeu um link para trabalhar na PSI Social? Abra o link do seu e-mail para criar sua senha. <button type="button" class="link-btn" data-nav="activate">Tenho um código antigo</button></p>
  </form></div></section>`;
  document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    if (isRegister) data.termsAccepted = e.target.elements.termsAccepted?.checked === true;
    const submitBtn = document.getElementById('authSubmit');
    submitBtn.disabled = true; submitBtn.textContent = 'Aguarde…';
    try {
      const out = await api(isRegister ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: JSON.stringify(data) });
      if (out.pendingEmailConfirmation) { document.getElementById('authError').textContent = ''; toast(out.message); app.innerHTML = `<section class="auth-shell"><div class="card auth-card"><p class="eyebrow">PSI Social</p><h1>Confira seu e-mail</h1><p>${esc(out.message)}</p><p class="muted">Verifique também spam/lixo eletrônico.</p></div></section>`; return; }
      me = out.user; renderNav(); toast(`Olá, ${me.name.split(' ')[0]}!`); navigateToView(me.mustChangePassword ? 'profile' : isCompanyUi() ? 'companyArea' : isStaff() ? 'dashboard' : 'clientArea');
      const pendingPlan = (() => { try { const v = sessionStorage.getItem('psi_pending_plan'); sessionStorage.removeItem('psi_pending_plan'); return v; } catch (_) { return null; } })();
      if (pendingPlan && !isStaff()) setTimeout(() => buyPlan(pendingPlan), 350);
      const pendingBooking = consumePendingBooking();
      if (pendingBooking && !isStaff() && !isCompanyUi()) {
        pendingBookingRestore = pendingBooking; bookingEntryMode = pendingBooking.mode === 'quinzenal' ? 'quinzenal' : 'avulsa'; bookingEntryRequested = true;
        navigateToView('clientArea');
      }
    } catch (err) {
      document.getElementById('authError').textContent = err.message;
      submitBtn.disabled = false; submitBtn.textContent = isRegister ? 'Criar conta' : 'Entrar';
    }
  });
}
function forgotForm() {
  app.innerHTML = `<section class="auth-shell"><div class="card auth-card">
  <p class="eyebrow">PSI Social</p><h1>Esqueci minha senha</h1>
  <p class="muted">Informe seu e-mail. Se houver uma conta ativa, enviaremos um link válido por 1 hora para criar uma nova senha.</p>
  <form id="forgotForm"><label>E-mail<input name="email" type="email" required autocomplete="email" inputmode="email"></label>
  <p class="small" id="forgotMsg" role="status"></p>
  <button class="btn primary btn-block" id="forgotSubmit">Enviar link</button>
  <p><button type="button" class="btn" data-nav="login">Voltar para entrar</button></p></form></div></section>`;
  document.getElementById('forgotForm').addEventListener('submit', async (e) => {
    e.preventDefault(); const btn=document.getElementById('forgotSubmit'); btn.disabled=true; btn.textContent='Enviando…';
    try { const out=await api('/api/auth/forgot-password',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target).entries()))});
      document.getElementById('forgotMsg').textContent=out.message; btn.textContent='Link solicitado';
    } catch(err){ document.getElementById('forgotMsg').textContent=err.message; btn.disabled=false; btn.textContent='Enviar link'; }
  });
}
async function activateForm(token = '') {
  const activationToken = token || new URLSearchParams(location.search).get('ativar') || '';
  if (!activationToken) {
    app.innerHTML = `<section class="auth-shell"><div class="card auth-card">
      <p class="eyebrow">Equipe PSI Social</p><h1>Ativar conta da equipe</h1>
      <p class="muted">O acesso de funcionários é ativado pelo <strong>link seguro enviado ao e-mail cadastrado</strong>. Abra esse link para criar sua própria senha.</p>
      <p class="muted small">Se o link expirou, peça ao administrador para reenviar em Equipe. Links antigos de código continuam aceitos abaixo.</p>
      <form id="activateForm">
        <label>E-mail cadastrado<input name="email" type="email" required autocomplete="email"></label>
        <label>Código antigo<input name="inviteCode" required autocomplete="one-time-code" placeholder="PSI-XXXX-XXXX-XXXX"></label>
        <label>Telefone/WhatsApp<input name="phone" autocomplete="tel"></label>
        <label>Criar senha<input name="password" type="password" required minlength="10" autocomplete="new-password"></label>
        <label>Confirmar senha<input name="confirmPassword" type="password" required minlength="10" autocomplete="new-password"></label>
        <p class="muted small">Mínimo de 10 caracteres, com letra e número.</p>
        <p class="error" id="activateError" role="alert"></p>
        <button class="btn primary btn-block">Ativar minha conta</button>
        <p><button type="button" class="btn" data-nav="login">Voltar para entrar</button></p>
      </form></div></section>`;
  } else {
    app.innerHTML = `<section class="auth-shell"><div class="card auth-card"><p class="loading">Validando seu link seguro…</p></div></section>`;
    let info;
    try {
      info = await api(`/api/auth/activation?token=${encodeURIComponent(activationToken)}`);
    } catch (err) {
      app.innerHTML = `<section class="auth-shell"><div class="card auth-card">
        <p class="eyebrow">Equipe PSI Social</p><h1>Link não válido</h1>
        <p class="error" role="alert">${esc(err.message)}</p>
        <p class="muted">Links de ativação são pessoais, valem por 7 dias e só podem ser usados uma vez. Peça ao administrador para reenviar um novo link para o seu e-mail.</p>
        <p><button type="button" class="btn primary" data-nav="login">Ir para entrar</button></p>
      </div></section>`;
      return;
    }
    const reset = ['reset','password_reset'].includes(info.purpose);
    app.innerHTML = `<section class="auth-shell"><div class="card auth-card">
      <p class="eyebrow">PSI Social</p>
      <h1>${reset ? 'Crie uma nova senha' : 'Ative sua conta'}</h1>
      <div class="activation-person">
        <strong>${esc(info.name)}</strong>
        <span>${esc(info.roleLabel)} · ${esc(info.email)}</span>
        <span>Link válido até ${fmtDate(info.expiresAt)}</span>
      </div>
      <p class="muted">Crie sua própria senha abaixo. O administrador não define nem conhece sua senha.</p>
      <form id="activateForm">
        <label>Telefone/WhatsApp<input name="phone" autocomplete="tel" placeholder="Opcional"></label>
        <label>Criar senha<input name="password" type="password" required minlength="10" autocomplete="new-password" placeholder="Mín. 10 caracteres, letra e número"></label>
        <label>Confirmar senha<input name="confirmPassword" type="password" required minlength="10" autocomplete="new-password"></label>
        <p class="muted small">Use pelo menos 10 caracteres, com letra e número. Não reutilize a senha do seu e-mail.</p>
        <p class="error" id="activateError" role="alert"></p>
        <button class="btn primary btn-block">${reset ? 'Salvar nova senha e entrar' : 'Ativar minha conta e entrar'}</button>
      </form></div></section>`;
  }
  document.getElementById('activateForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    if (activationToken) data.token = activationToken;
    const errorEl = document.getElementById('activateError');
    if (data.password !== data.confirmPassword) { errorEl.textContent = 'A confirmação não confere com a senha.'; return; }
    try {
      const out = await api('/api/auth/activate', { method: 'POST', body: JSON.stringify(data) });
      me = out.user; renderNav();
      history.replaceState({}, '', location.pathname);
      toast(out.message || 'Conta ativada.');
      navigateToView(isStaff() ? 'dashboard' : 'clientArea');
    } catch (err) { errorEl.textContent = err.message; }
  });
}
function testProductCardHtml() {
  if (!me || !hasRoleUi('administrador_geral')) return '';
  return `<section class="card test-product-card" aria-label="Produto de teste interno">
    <div>
      <p class="eyebrow">Teste interno temporário</p>
      <h2>Produto de teste — ${money(1)}</h2>
      <p class="muted">Somente para testar o fluxo de pagamento e o reconhecimento pelo sistema. Não é consulta, não é plano e não libera créditos.</p>
      <p class="small" data-test-status>Carregando status do teste…</p>
    </div>
    <div class="row-actions" data-test-actions></div>
  </section>`;
}
async function hydrateTestProductCards(autoCheck = true) {
  if (!me || !hasRoleUi('administrador_geral')) return;
  const cards = document.querySelectorAll('.test-product-card');
  if (!cards.length || !me) return;
  let latest = null;
  try {
    latest = (await api('/api/test-product/status')).latest;
    if (autoCheck && latest && latest.status === 'pending') {
      const out = await api(`/api/payments/${latest.id}/check`, { method: 'POST' }).catch(() => null);
      if (out && out.confirmed) latest = (await api('/api/test-product/status')).latest;
    }
  } catch (_) { document.querySelectorAll('.test-product-card').forEach(c => c.remove()); return; }
  cards.forEach(card => {
    const statusEl = card.querySelector('[data-test-status]');
    const actionsEl = card.querySelector('[data-test-actions]');
    if (!statusEl || !actionsEl) return;
    if (latest && latest.status === 'paid') {
      statusEl.innerHTML = `<strong class="ok">Pagamento de teste confirmado</strong> · ${money(latest.amount)} · ${fmtDate(latest.paidAt || latest.createdAt)}`;
      actionsEl.innerHTML = `<button class="btn" onclick="buyTestProduct()">Testar novamente — ${money(1)}</button>`;
    } else if (latest && latest.status === 'pending') {
      statusEl.innerHTML = `<strong>Pagamento de teste pendente</strong> · ${money(latest.amount)} · criado em ${fmtDate(latest.createdAt)}. Não pague duas vezes.`;
      actionsEl.innerHTML = `<button class="btn primary" onclick="checkout('${latest.id}')">Pagar ${money(1)}</button><button class="btn" onclick="checkTestProduct('${latest.id}')">Já paguei — verificar</button>`;
    } else {
      statusEl.textContent = 'Nenhum pagamento de teste confirmado ainda.';
      actionsEl.innerHTML = `<button class="btn primary" onclick="buyTestProduct()">Pagar ${money(1)}</button>`;
    }
  });
}
window.buyTestProduct = async () => {
  try {
    const out = await api('/api/test-product/purchase', { method: 'POST' });
    if (out.message) toast(out.message);
    await checkout(out.payment.id);
  } catch (err) { toast(err.message); }
};
window.checkTestProduct = async (id) => {
  try {
    const out = await api(`/api/payments/${id}/check`, { method: 'POST' });
    toast(out.confirmed ? 'Pagamento de teste confirmado!' : out.message);
    await hydrateTestProductCards(false);
  } catch (err) { toast(err.message); }
};
async function payButton(payment) {
  if (payment.status !== 'paid' && payment.status !== 'pending') return `<span class="muted">${esc({refunded:'Reembolsado',cancelled:'Cancelado',expired:'Expirado',failed:'Falhou'}[payment.status] || payment.status || '')}</span>`;
  if (payment.status === 'paid') return `<span class="ok">${payment.type === 'test_product' ? `Pagamento de teste confirmado${payment.paidAt ? ` · ${fmtDate(payment.paidAt)}` : ''}` : 'Pago'}</span>`;
  return `<button class="btn primary" onclick="checkout('${payment.id}')">Pagar ${money(payment.amount)}</button>
          <button class="btn" onclick="checkPayment('${payment.id}')">Já paguei — verificar</button>`;
}
window.payBalance = (id) => guarded('payBalance'+id, async () => { try { const out=await api(`/api/appointments/${id}/balance-payment`,{method:'POST'}); await checkout(out.payment.id); } catch(err){ toast(err.message); } });
function showPaymentTransition(summary, initPoint, options = {}) {
  { const old=document.getElementById('paymentTransition'); if(old) unmountModal(old); }
  const appt = summary?.appointment; const plan = summary?.plan; const pkgAppts = Array.isArray(summary?.appointments) ? summary.appointments : null;
  const when = appt?.slot ? `${fmtDayLong(appt.slot)} às ${fmtTime(appt.slot)}` : '';
  const holdUntil = appt?.holdExpiresAt ? fmtDate(appt.holdExpiresAt) : '';
  const holdText = options.preview && appt
    ? (pkgAppts ? 'Os dois horários ainda <strong>não estão reservados</strong>: a trava de 10 minutos começa ao tocar em Continuar pagamento.' : 'O horário ainda <strong>não está reservado</strong>: a trava de 10 minutos começa ao tocar em Continuar pagamento.')
    : holdUntil
    ? `⏳ Horário travado até <strong>${esc(holdUntil)}</strong>. A consulta é confirmada após o pagamento.`
    : plan
      ? 'Os créditos são liberados após a confirmação do pagamento.'
      : appt
        ? 'Conclua o pagamento para deixar tudo certo antes da sessão.'
        : '';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay payment-transition-overlay'; overlay.id = 'paymentTransition'; overlay.dataset.historyModal = '1';
  overlay.innerHTML = `<div class="modal-card payment-transition" role="dialog" aria-modal="true" aria-labelledby="payTransitionTitle">
    <div class="payment-transition-body">
      <p class="eyebrow">PSI Social · Pagamento seguro</p>
      <h2 id="payTransitionTitle">${esc(options.title || 'Confirmar pagamento')}</h2>
      ${options.preview ? '<p class="payment-preview-note">Nenhum pedido criado ainda — só ao tocar em <strong>Continuar pagamento</strong>.</p>' : ''}
      <div class="payment-summary">
        <p class="payment-summary-title"><strong>${esc(summary?.title || 'Pagamento PSI Social')}</strong></p>
        ${appt ? `<p><span>Atendimento</span><strong>${esc(appt.service || 'Consulta online')}</strong></p>
        <p><span>Profissional</span><strong>${esc(appt.psychologistName || '')}${appt.psychologistCrp ? ` · ${esc(appt.psychologistCrp)}` : ''}</strong></p>
        ${pkgAppts && pkgAppts.length > 1
          ? pkgAppts.map((a, i) => `<p><span>${i + 1}ª consulta</span><strong>${esc(fmtDayLong(a.slot))} às ${esc(fmtTime(a.slot))}<small>horário de Brasília</small></strong></p>`).join('')
          : when ? `<p><span>Data e horário</span><strong>${esc(when)}<small>horário de Brasília</small></strong></p>` : ''}` : ''}
        ${plan ? `<p><span>Profissional</span><strong>Bruna Rafaela Vieira Rocha, psicóloga · CRP 04/87168</strong></p>
        <p><span>Plano</span><strong>${esc(plan.name)}</strong></p>
        <p><span>Consultas</span><strong>${plan.credits} créditos de consulta</strong></p>
        <p><span>Validade</span><strong>${esc(plan.validityLabel)}</strong></p>` : ''}
        <p><span>Forma de pagamento</span><strong>Pix ou cartão</strong></p>
        ${plan ? '<p><span>Parcelamento</span><strong>Até 10x no cartão<small>possível acréscimo do Mercado Pago/cartão</small></strong></p>' : ''}
        <p class="payment-total"><span>A pagar agora</span><strong>${money(summary?.amount || 0)}</strong></p>
        ${!pkgAppts && appt && Math.max(0, (appt.remainingDue || 0) - (summary?.amount || 0)) > 0 && appt.status !== 'confirmed' ? `<p><span>Saldo restante depois</span><strong>${money(Math.max(0, appt.remainingDue - summary.amount))}</strong></p>` : appt?.status === 'confirmed' && appt.remainingDue > 0 ? '<p><span>Saldo restante depois</span><strong>R$ 0,00</strong></p>' : ''}
      </div>
      ${holdText ? `<p class="payment-hold">${holdText}</p>` : ''}
      <p class="payment-methods-note"><strong>Mercado Pago seguro</strong> · Pix ou cartão, sem boleto.${plan ? ' Até 10x pode ter acréscimo — confira o total final.' : ''}</p>
      <p class="error small payment-transition-error" id="payTransitionError" role="alert"></p>
    </div>
    <div class="modal-actions payment-actions">
      <button type="button" class="btn payment-back" id="payTransitionBack">Voltar</button>
      ${initPoint
        ? `<a class="btn primary payment-continue" id="payTransitionContinue" href="${esc(initPoint)}" rel="noopener">Continuar pagamento</a>`
        : '<button type="button" class="btn primary payment-continue" id="payTransitionContinue">Continuar pagamento</button>'}
    </div>
  </div>`;
  mountModal(overlay);
  const backBtn = overlay.querySelector('#payTransitionBack');
  const continueBtn = overlay.querySelector('#payTransitionContinue');
  const errorEl = overlay.querySelector('#payTransitionError');
  let busy = false;
  const close = () => {
    if (busy) return;
    unmountModal(overlay);
    if (typeof options.onClose === 'function') options.onClose();
    else if (isPureClientUi()) views.clientArea();
  };
  // X, Escape e clique fora usam o mesmo fechamento: na prévia do plano,
  // fechar não cria pedido nem pagamento.
  overlay._modalCloseAction = () => {
    if (typeof options.onClose === 'function') options.onClose();
    else if (isPureClientUi()) views.clientArea();
  };
  backBtn.onclick = close;
  if (!initPoint && typeof options.onContinue === 'function') {
    continueBtn.onclick = async () => {
      if (busy) return;
      busy = true; overlay._busy = true;
      backBtn.disabled = true; continueBtn.disabled = true;
      continueBtn.textContent = 'Criando pedido seguro…';
      errorEl.textContent = '';
      try {
        await options.onContinue();
        if (!overlay.isConnected) return; // voltou/fechou no meio: não força navegação
      } catch (err) {
        if (!overlay.isConnected) return;
        busy = false; overlay._busy = false;
        backBtn.disabled = false; continueBtn.disabled = false;
        continueBtn.textContent = 'Continuar pagamento';
        errorEl.textContent = err.message || 'Não foi possível continuar. Tente novamente.';
      }
    };
  }
  continueBtn.focus({ preventScroll: true });
}
window.checkout = (id) => guarded('checkout'+id, async () => {
  try {
    toast('Preparando pagamento seguro…');
    const out = await api(`/api/payments/${id}/checkout`, { method: 'POST' });
    if (out.initPoint) showPaymentTransition(out.summary || {}, out.initPoint);
    else { toast('Pagamento já confirmado.'); if (isPureClientUi()) views.clientArea(); }
  } catch (err) { toast(err.message); if (isPureClientUi()) views.clientArea(); }
});
window.checkPayment = (id) => guarded('check'+id, async () => {
  try { const out = await api(`/api/payments/${id}/check`, { method: 'POST' }); toast(out.confirmed ? 'Pagamento confirmado!' : out.message); views.clientArea(); }
  catch (err) { toast(err.message); }
});
function openCancelModal({ id, service = '', slot = '', status = '', clientName = '', price = 0, paidAmount = 0, paymentMethod = '', createdAt = '', channel = '', employeeAmount = 0, companyAmount = 0, packageId = '' } = {}) {
  const hoursUntil = slot ? (new Date(slot) - Date.now()) / 3600e3 : 0;
  const daysSince = createdAt ? (Date.now() - new Date(createdAt)) / 864e5 : 99;
  let preview = '';
  if (status === 'held') preview = packageId
    ? 'Pacote quinzenal ainda não pago: cancelar libera os dois horários e cancela o pagamento pendente do pacote. Nada é cobrado.'
    : 'Nenhum pagamento confirmado: nada é cobrado e o horário é liberado.';
  else if (paymentMethod === 'credit') preview = hoursUntil >= 24 ? 'O crédito volta para o seu plano.' : 'Com menos de 24h, o crédito é consumido.';
  else if (paidAmount > 0 && daysSince <= 7 && hoursUntil > 0) preview = `Reembolso integral previsto: ${money(paidAmount)} (até 7 dias da contratação, antes da sessão).`;
  else if (paidAmount > 0 && hoursUntil > 72) preview = `Reembolso previsto: ${money(Math.max(0, paidAmount - Math.round(price * 0.20)))} (retenção de 20% do valor total).`;
  else if (paidAmount > 0 && hoursUntil >= 24) preview = `Reembolso previsto: ${money(Math.max(0, paidAmount - Math.round(price * 0.30)))} (retenção de 30% do valor total).`;
  else if (paidAmount > 0) preview = 'Com menos de 24h, não há reembolso do valor já pago.';
  if (channel === 'corporate') preview = clientName
    ? 'Cancelamento pela clínica: reembolso integral da parte do funcionário e sem cobrança de subsídio à empresa.'
    : hoursUntil >= 24
      ? `Convênio: reembolso integral da sua parte${paidAmount ? ` (${money(paidAmount)})` : ''}, sem cobrança de subsídio e sem contar no limite.`
      : `Convênio com menos de 24h: sem reembolso da sua parte, conta no limite${companyAmount ? ` e o subsídio de ${money(companyAmount)} é cobrado da empresa` : ''}.`;
  else if (channel === 'family') preview = clientName
    ? 'Cancelamento pela clínica: reembolso integral ao familiar.'
    : hoursUntil >= 24 ? `Familiar vinculado: reembolso integral${paidAmount ? ` de ${money(paidAmount)}` : ''}. Sem relatório à empresa.`
      : 'Familiar vinculado com menos de 24h: sem reembolso. Sem relatório à empresa.';
  else if (clientName) preview = 'Cancelamento pela clínica: reembolso integral/crédito devolvido ao paciente.';
  if (packageId && status === 'confirmed') preview += ' Pacote quinzenal: vale só para esta consulta (R$ 100); a outra continua confirmada.';
  document.getElementById('cancelModal')?.remove();
  const isHeld = status === 'held';
  const when = slot ? `${fmtDayLong(slot)} às ${fmtTime(slot)}` : '';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'cancelModal';
  overlay.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="cancelModalTitle" aria-describedby="cancelModalText">
      <p class="eyebrow">${isHeld ? 'Cancelar reserva' : 'Cancelar consulta'}</p>
      <h2 id="cancelModalTitle">${isHeld ? 'Cancelar esta reserva?' : 'Cancelar esta consulta?'}</h2>
      <div id="cancelModalText" class="modal-details">
        ${clientName ? `<p><strong>Paciente:</strong> ${esc(clientName)}</p>` : ''}
        ${service ? `<p><strong>Atendimento:</strong> ${esc(service)}</p>` : ''}
        ${when ? `<p><strong>Data e horário:</strong> ${esc(when)} (horário de Brasília)</p>` : ''}
        <p class="muted">${isHeld
          ? 'O horário será liberado na hora e o pagamento pendente desta reserva será cancelado.'
          : 'A política de cancelamento dos Termos será aplicada e o horário será liberado.'}</p>
        ${preview ? `<p><strong>${esc(preview)}</strong></p>` : ''}
      </div>
      <p class="error small" id="cancelModalError" role="alert"></p>
      <div class="modal-actions">
        <button type="button" class="btn" id="cancelModalBack">Voltar</button>
        <button type="button" class="btn danger" id="cancelModalConfirm">${isHeld ? 'Sim, cancelar reserva' : 'Sim, cancelar consulta'}</button>
      </div>
    </div>`;
  mountModal(overlay);
  const backBtn = overlay.querySelector('#cancelModalBack');
  const confirmBtn = overlay.querySelector('#cancelModalConfirm');
  const errorEl = overlay.querySelector('#cancelModalError');
  const previouslyFocused = document.activeElement;
  const close = () => {
    unmountModal(overlay);
    document.removeEventListener('keydown', onKeydown);
    if (previouslyFocused && previouslyFocused.isConnected && previouslyFocused.focus) previouslyFocused.focus();
  };
  const onKeydown = (e) => { if (e.key === 'Escape' && !confirmBtn.disabled) close(); };
  document.addEventListener('keydown', onKeydown);
  overlay.addEventListener('click', (e) => { if (e.target === overlay && !confirmBtn.disabled) close(); });
  backBtn.addEventListener('click', close);
  confirmBtn.addEventListener('click', async () => {
    confirmBtn.disabled = true; backBtn.disabled = true; overlay._busy = true;
    confirmBtn.textContent = 'Cancelando…';
    errorEl.textContent = '';
    try {
      const out = await api(`/api/appointments/${id}/cancel`, { method: 'POST' });
      close();
      toast(out.policy || 'Cancelamento registrado.');
      if (isClientUi() && !panelMode) await views.clientArea(); else views.dashboard();
    } catch (err) {
      errorEl.textContent = err.message; overlay._busy = false;
      confirmBtn.disabled = false; backBtn.disabled = false;
      confirmBtn.textContent = isHeld ? 'Sim, cancelar reserva' : 'Sim, cancelar consulta';
    }
  });
  backBtn.focus();
}
window.cancelAppt = (id, details = {}) => openCancelModal({ id, ...details });
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-cancel-appt]');
  if (!btn) return;
  e.preventDefault();
  openCancelModal({
    id: btn.dataset.cancelAppt,
    service: btn.dataset.service || '',
    slot: btn.dataset.slot || '',
    status: btn.dataset.status || '',
    clientName: btn.dataset.clientName || '',
    price: Number(btn.dataset.price || 0), paidAmount: Number(btn.dataset.paid || 0), packageId: btn.dataset.packageId || '',
    paymentMethod: btn.dataset.method || '', createdAt: btn.dataset.created || '', channel: btn.dataset.channel || '', employeeAmount: Number(btn.dataset.employeeAmount || 0), companyAmount: Number(btn.dataset.companyAmount || 0),
  });
});
/* ---------- Remarcação (cliente e admin/recepção) ----------
   Reaproveita o mesmo calendário mensal + horários do agendamento
   (mesmas classes, mesmos endpoints de disponibilidade) dentro de um
   modal. Regra da interface: só consultas reservadas/confirmadas com
   mais de 24h de antecedência; o servidor valida de novo ao confirmar. */
const canRescheduleAppt = (a) => Boolean(a && ['confirmed', 'held'].includes(a.status)
  && new Date(a.slot).getTime() > Date.now() + 24 * 3600e3);
function rescheduleBtnHtml(a, { showClient = false } = {}) {
  if (!canRescheduleAppt(a)) return '';
  return `<button type="button" class="btn" data-reschedule-appt="${esc(a.id)}"
    data-service="${esc(a.service || '')}" data-slot="${esc(a.slot || '')}" data-status="${esc(a.status || '')}"
    ${showClient ? `data-client-name="${esc(a.clientName || '')}"` : ''}
    data-psychologist-id="${esc(a.psychologistId || '')}"
    data-psychologist-name="${esc(a.psychologistName || '')}"
    data-psychologist-crp="${esc(a.psychologistCrp || '')}">Remarcar</button>`;
}
function openRescheduleModal({ id, service = '', slot = '', status = '', clientName = '', psychologistId = '', psychologistName = '', psychologistCrp = '' } = {}) {
  document.getElementById('rescheduleModal')?.remove();
  const MONTH_NAMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const pad2 = (n) => String(n).padStart(2, '0');
  const keyOf = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
  const parseKey = (key) => { const [y, m, d] = String(key).split('-').map(Number); return { y, m, d }; };
  const todayKey = dayKey(new Date().toISOString());
  const todayParts = parseKey(todayKey);
  const bookingWindow = (pub && pub.bookingWindow) || (() => {
    const limit = new Date(Date.UTC(todayParts.y, todayParts.m - 1 + 13, 0));
    return { minDate: todayKey, maxDate: keyOf(limit.getUTCFullYear(), limit.getUTCMonth() + 1, limit.getUTCDate()) };
  })();
  const minParts = parseKey(bookingWindow.minDate);
  const maxParts = parseKey(bookingWindow.maxDate);
  const monthIndex = (y, m) => y * 12 + (m - 1);
  const minMonthIdx = monthIndex(minParts.y, minParts.m);
  const maxMonthIdx = monthIndex(maxParts.y, maxParts.m);
  const isHolidayKey = (key) => { const { m, d } = parseKey(key); return (m === 12 && d === 25) || (m === 1 && d === 1); };
  const weekdayOf = (key) => { const { y, m, d } = parseKey(key); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
  const longDateOfKey = (key) => { const { y, m, d } = parseKey(key); return capFirst(new Date(Date.UTC(y, m - 1, d, 15)).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })); };
  const psychQuery = psychologistId ? `&psychologistId=${encodeURIComponent(psychologistId)}` : '';
  const currentWhen = slot ? `${fmtDayLong(slot)} às ${fmtTime(slot)}` : '';

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay reschedule-overlay';
  overlay.id = 'rescheduleModal';
  overlay.innerHTML = `
    <div class="modal-card reschedule-card schedule-modal-card" role="dialog" aria-modal="true" aria-labelledby="rescheduleTitle">
      <div class="booking-panel-head">
        <div>
          <p class="eyebrow">Remarcar consulta</p>
          <h2 id="rescheduleTitle">Escolha o novo dia e horário</h2>
          <p class="muted small">
            ${clientName ? `<strong>${esc(clientName)}</strong> · ` : ''}${service ? `${esc(service)} · ` : ''}horário atual: <strong>${esc(currentWhen)}</strong> (Brasília).
            ${psychologistName ? `Com ${esc(psychologistName)}${psychologistCrp ? ` · ${esc(psychologistCrp)}` : ''}.` : ''}
          </p>
          <p class="muted small">${status === 'held'
            ? 'É uma reserva aguardando pagamento: ao remarcar, o novo horário fica reservado por 10 minutos.'
            : 'O pagamento ou crédito já registrado continua valendo — só muda a data e o horário. O link da sessão anterior deixa de valer e o novo chega entre 24h e 2h antes.'}
            Remarcação online até 24 horas antes da consulta.</p>
        </div>
        <button type="button" class="btn" id="rescheduleClose" data-modal-own-close aria-label="Fechar remarcação">Fechar</button>
      </div>
      <div class="schedule-layout reschedule-layout">
        <div class="schedule-calendar">
          <p class="schedule-label" id="rescheduleCalendarLabel">1. Escolha a nova data</p>
          <div class="calendar-controls">
            <button type="button" class="btn calendar-nav" id="rCalPrev" aria-label="Mês anterior">‹</button>
            <label class="visually-hidden" for="rCalMonth">Mês</label>
            <select id="rCalMonth" aria-label="Mês"></select>
            <label class="visually-hidden" for="rCalYear">Ano</label>
            <select id="rCalYear" aria-label="Ano"></select>
            <button type="button" class="btn calendar-nav" id="rCalNext" aria-label="Próximo mês">›</button>
            <button type="button" class="btn calendar-today" id="rCalToday">Hoje</button>
          </div>
          <div class="calendar-weekdays" aria-hidden="true"><span>dom</span><span>seg</span><span>ter</span><span>qua</span><span>qui</span><span>sex</span><span>sáb</span></div>
          <div class="calendar-grid" id="rCalendarGrid" role="group" aria-labelledby="rescheduleCalendarLabel"></div>
          <p class="muted small calendar-legend">Dias úteis · horário de Brasília.</p>
        </div>
        <div class="schedule-times">
          <p class="schedule-label" id="rTimesTitle">2. Horários disponíveis</p>
          <div id="rTimeGroups" aria-live="polite"><p class="muted">Carregando horários…</p></div>
        </div>
      </div>
      <div class="reschedule-footer">
        <div class="booking-chosen">
          <strong id="rSumWhen">Nenhum novo horário escolhido</strong>
          <span class="muted small">Confira o novo horário antes de confirmar. Seu horário atual continua valendo até a confirmação.</span>
          <span class="error small" id="rescheduleError" role="alert"></span>
        </div>
        <div class="modal-actions reschedule-actions">
          <button type="button" class="btn" id="rescheduleBack">Voltar sem remarcar</button>
          <button type="button" class="btn primary" id="rescheduleConfirm" disabled>Confirmar remarcação</button>
        </div>
      </div>
    </div>`;
  mountModal(overlay);
  const $ = (elId) => overlay.querySelector('#' + elId);
  const previouslyFocused = document.activeElement;
  // Abre no mês da consulta atual (não em hoje), dentro da janela.
  const slotDay = slot ? dayKey(slot) : '';
  let selectedDay = slotDay && slotDay >= bookingWindow.minDate && slotDay <= bookingWindow.maxDate
    ? slotDay : (todayKey < bookingWindow.minDate ? bookingWindow.minDate : todayKey);
  let calYear = parseKey(selectedDay).y;
  let calMonth = parseKey(selectedDay).m;
  let monthAvailability = {};
  let chosenSlot = null;
  let submitting = false;
  let dayRequestSeq = 0;
  let monthRequestSeq = 0;

  const close = () => {
    if (submitting) return;
    unmountModal(overlay);
    document.removeEventListener('keydown', onKeydown);
    if (previouslyFocused && previouslyFocused.isConnected && previouslyFocused.focus) previouslyFocused.focus();
  };
  const onKeydown = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKeydown);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  $('rescheduleClose').addEventListener('click', close);
  $('rescheduleBack').addEventListener('click', close);

  function updateSummary() {
    $('rSumWhen').textContent = chosenSlot
      ? `Novo horário: ${fmtDayLong(chosenSlot)} às ${fmtTime(chosenSlot)}`
      : 'Nenhum novo horário escolhido';
    $('rescheduleConfirm').disabled = submitting || !chosenSlot
      || (slot && new Date(chosenSlot).getTime() === new Date(slot).getTime());
  }
  function dayDisabledReason(key) {
    if (key < bookingWindow.minDate) return 'Data passada';
    if (key > bookingWindow.maxDate) return 'Fora do período de agendamento';
    if (isHolidayKey(key)) return 'Feriado — sem atendimento';
    const wd = weekdayOf(key);
    if (wd === 0 || wd === 6) return 'Fim de semana — sem atendimento';
    const info = monthAvailability[key];
    if (info && !info.slots) return info.reason === 'full' ? 'Sem horários livres neste dia' : 'Sem atendimento neste dia';
    return '';
  }
  function renderCalendar(focusKey = null) {
    if (!focusKey && document.activeElement && document.activeElement.dataset && document.activeElement.dataset.rday) {
      focusKey = document.activeElement.dataset.rday;
    }
    const idx = monthIndex(calYear, calMonth);
    $('rCalPrev').disabled = submitting || idx <= minMonthIdx;
    $('rCalNext').disabled = submitting || idx >= maxMonthIdx;
    $('rCalMonth').innerHTML = MONTH_NAMES.map((name, i) => {
      const m = i + 1;
      const disabled = monthIndex(calYear, m) < minMonthIdx || monthIndex(calYear, m) > maxMonthIdx;
      return `<option value="${m}" ${m === calMonth ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${name}</option>`;
    }).join('');
    let years = '';
    for (let y = minParts.y; y <= maxParts.y; y++) years += `<option value="${y}" ${y === calYear ? 'selected' : ''}>${y}</option>`;
    $('rCalYear').innerHTML = years;
    const firstWeekday = new Date(Date.UTC(calYear, calMonth - 1, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(calYear, calMonth, 0)).getUTCDate();
    let cells = '<span class="calendar-blank" aria-hidden="true"></span>'.repeat(firstWeekday);
    for (let d = 1; d <= daysInMonth; d++) {
      const key = keyOf(calYear, calMonth, d);
      const reason = dayDisabledReason(key);
      const info = monthAvailability[key];
      const classes = ['calendar-day', key === selectedDay ? 'selected' : '', key === todayKey ? 'today' : '', info && info.slots ? 'has-slots' : ''].filter(Boolean).join(' ');
      cells += `<button type="button" class="${classes}" data-rday="${key}" ${reason || submitting ? 'disabled' : ''}
        aria-pressed="${key === selectedDay}"
        aria-label="${longDateOfKey(key)}${key === todayKey ? ' (hoje)' : ''}${reason ? ` — ${reason}` : info && info.slots ? ` — ${info.slots} horário(s) livre(s)` : ''}"
        ${reason ? `title="${reason}"` : ''}>${d}</button>`;
    }
    $('rCalendarGrid').innerHTML = cells;
    $('rCalendarGrid').querySelectorAll('[data-rday]').forEach(b => b.addEventListener('click', () => selectDay(b.dataset.rday)));
    if (focusKey) {
      const target = $('rCalendarGrid').querySelector(`[data-rday="${focusKey}"]:not(:disabled)`);
      if (target) target.focus();
    }
  }
  async function loadMonthAvailability() {
    const seq = ++monthRequestSeq;
    try {
      const out = await api(`/api/availability/month?month=${calYear}-${pad2(calMonth)}${psychQuery}`);
      if (seq !== monthRequestSeq || !overlay.isConnected) return;
      monthAvailability = out.days || {};
      renderCalendar();
    } catch (_) { /* calendário continua pelas regras locais; erro aparece ao abrir o dia */ }
  }
  function setCalendarMonth(y, m, focusKey = null) {
    const idx = Math.min(maxMonthIdx, Math.max(minMonthIdx, monthIndex(y, m)));
    calYear = Math.floor(idx / 12);
    calMonth = (idx % 12) + 1;
    monthAvailability = {};
    renderCalendar(focusKey);
    loadMonthAvailability();
  }
  const REASON_TEXT = {
    weekend: 'Não há atendimento em fins de semana. Escolha um dia útil no calendário.',
    holiday: 'É feriado e não há atendimento neste dia.',
    closed: 'A clínica está fechada neste dia. Escolha outra data no calendário.',
    past: 'Esta data já passou. Escolha uma data a partir de hoje.',
    beyond_horizon: 'Ainda não abrimos agendamentos para esta data. Escolha uma data dentro dos próximos 12 meses.',
    full: 'Todos os horários deste dia já estão ocupados.',
  };
  async function loadDayTimes(autoAdvance = false) {
    const seq = ++dayRequestSeq;
    const box = $('rTimeGroups');
    $('rTimesTitle').textContent = `2. Horários de ${longDateOfKey(selectedDay)}`;
    box.innerHTML = '<p class="muted" role="status">Carregando horários…</p>';
    let out;
    try {
      out = await api(`/api/availability/day?date=${selectedDay}${psychQuery}`);
    } catch (err) {
      if (seq !== dayRequestSeq || !overlay.isConnected) return;
      box.innerHTML = `<div class="empty-state"><strong>Não foi possível carregar os horários</strong>
        <p class="muted">${esc(err.message)} Seu horário atual continua valendo.</p>
        <button type="button" class="btn primary" id="rRetryDay">Tentar de novo</button></div>`;
      $('rRetryDay').addEventListener('click', () => loadDayTimes());
      return;
    }
    if (seq !== dayRequestSeq || !overlay.isConnected) return;
    const slots = (out.slots || []).filter(x => !slot || new Date(x).getTime() !== new Date(slot).getTime());
    if (chosenSlot && !$('mpSpecificToggle')?.checked && !slots.includes(chosenSlot)) { chosenSlot = null; updateSummary(); }
    if (!slots.length) {
      const next = out.nextAvailableDate;
      if (autoAdvance && next && next !== selectedDay && next >= bookingWindow.minDate && next <= bookingWindow.maxDate) {
        selectedDay = next;
        const p = parseKey(next);
        setCalendarMonth(p.y, p.m);
        loadDayTimes(false);
        return;
      }
      box.innerHTML = `<div class="empty-state"><strong>Sem horários livres neste dia</strong>
        <p class="muted">${REASON_TEXT[out.reason] || 'Escolha outra data no calendário.'}</p>
        ${next ? `<button type="button" class="btn primary" id="rNextAvailableDay">Ver próximo dia disponível: ${longDateOfKey(next)}</button>` : ''}</div>`;
      if (next) $('rNextAvailableDay').addEventListener('click', () => {
        selectedDay = next; chosenSlot = null;
        const p = parseKey(next);
        setCalendarMonth(p.y, p.m);
        loadDayTimes(false); updateSummary();
      });
      return;
    }
    const group = (label, list) => list.length ? `
      <p class="time-label">${label}</p>
      <div class="time-grid">${list.map(x => `<button type="button" class="time-chip ${x === chosenSlot ? 'selected' : ''}" data-rslot="${x}" aria-pressed="${x === chosenSlot}" aria-label="${fmtDayLong(x)} às ${fmtTime(x)} (horário de Brasília)">${fmtTime(x)}</button>`).join('')}</div>` : '';
    box.innerHTML = group('Manhã', (out.morning || slots.filter(x => clinicHour(x) < 12)).filter(x => slots.includes(x)))
      + group('Tarde', (out.afternoon || slots.filter(x => clinicHour(x) >= 12)).filter(x => slots.includes(x)))
      + '<p class="muted small">Horário de Brasília.</p>';
    box.querySelectorAll('[data-rslot]').forEach(b => b.addEventListener('click', () => {
      chosenSlot = b.dataset.rslot;
      $('rescheduleError').textContent = '';
      box.querySelectorAll('[data-rslot]').forEach(x => {
        const on = x === b; x.classList.toggle('selected', on); x.setAttribute('aria-pressed', on);
      });
      updateSummary();
    }));
  }
  function selectDay(key) {
    selectedDay = key;
    chosenSlot = null;
    $('rescheduleError').textContent = '';
    renderCalendar(key);
    loadDayTimes(false);
    updateSummary();
  }
  $('rCalPrev').addEventListener('click', () => setCalendarMonth(calYear, calMonth - 1));
  $('rCalNext').addEventListener('click', () => setCalendarMonth(calYear, calMonth + 1));
  $('rCalMonth').addEventListener('change', (e) => setCalendarMonth(calYear, Number(e.target.value)));
  $('rCalYear').addEventListener('change', (e) => setCalendarMonth(Number(e.target.value), calMonth));
  $('rCalToday').addEventListener('click', () => {
    selectedDay = todayKey; chosenSlot = null;
    setCalendarMonth(todayParts.y, todayParts.m, todayKey);
    loadDayTimes(true); updateSummary();
  });
  $('rCalendarGrid').addEventListener('keydown', (e) => {
    const current = e.target.closest('[data-rday]');
    if (!current) return;
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      setCalendarMonth(calYear, calMonth + (e.key === 'PageDown' ? 1 : -1));
      const first = $('rCalendarGrid').querySelector('[data-rday]:not(:disabled)');
      if (first) first.focus();
      return;
    }
    const deltas = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (!(e.key in deltas)) return;
    e.preventDefault();
    let key = current.dataset.rday;
    for (let i = 0; i < 62; i++) {
      const p = parseKey(key);
      const next = new Date(Date.UTC(p.y, p.m - 1, p.d + deltas[e.key]));
      key = keyOf(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
      if (key < bookingWindow.minDate || key > bookingWindow.maxDate) return;
      if (!dayDisabledReason(key)) break;
    }
    const p = parseKey(key);
    if (p.y !== calYear || p.m !== calMonth) setCalendarMonth(p.y, p.m, key);
    else renderCalendar(key);
  });
  $('rescheduleConfirm').addEventListener('click', async () => {
    if (!chosenSlot || submitting) return;
    submitting = true;
    const confirmBtn = $('rescheduleConfirm');
    const backBtn = $('rescheduleBack');
    const closeBtn = $('rescheduleClose');
    confirmBtn.disabled = true; backBtn.disabled = true; closeBtn.disabled = true;
    confirmBtn.textContent = 'Remarcando…';
    $('rescheduleError').textContent = '';
    renderCalendar();
    try {
      const out = await api(`/api/appointments/${encodeURIComponent(id)}/reschedule`, {
        method: 'POST', body: JSON.stringify({ slot: chosenSlot }),
      });
      const newSlot = (out.appointment && out.appointment.slot) || chosenSlot;
      submitting = false;
      close();
      toast(`${out.message || 'Consulta remarcada.'} Novo horário: ${fmtDayLong(newSlot)} às ${fmtTime(newSlot)}.`);
      if (me && isClientUi() && !panelMode) await views.clientArea();
      else if (me && !isStaff()) views.dashboard();
      else adminDashboard('appointments');
    } catch (err) {
      submitting = false;
      confirmBtn.textContent = 'Confirmar remarcação';
      backBtn.disabled = false; closeBtn.disabled = false;
      $('rescheduleError').textContent = `Não foi possível remarcar: ${err.message} Seu horário atual (${currentWhen}) continua valendo. Escolha outro horário ou tente de novo.`;
      renderCalendar();
      updateSummary();
      loadMonthAvailability();
      loadDayTimes(false);
    }
  });
  renderCalendar();
  loadMonthAvailability();
  loadDayTimes(true);
  updateSummary();
  $('rescheduleClose').focus();
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-reschedule-appt]');
  if (!btn) return;
  e.preventDefault();
  openRescheduleModal({
    id: btn.dataset.rescheduleAppt,
    service: btn.dataset.service || '',
    slot: btn.dataset.slot || '',
    status: btn.dataset.status || '',
    clientName: btn.dataset.clientName || '',
    psychologistId: btn.dataset.psychologistId || '',
    psychologistName: btn.dataset.psychologistName || '',
    psychologistCrp: btn.dataset.psychologistCrp || '',
  });
});
async function clientDashboard() {
  const data = await api('/api/client/overview');
  const credits = data.userPlans.filter(p => p.status === 'active' && new Date(p.expiresAt) > new Date()).reduce((sum, p) => sum + p.creditsRemaining, 0);
  const nextAppt = data.appointments.filter(a => ['confirmed','held'].includes(a.status) && new Date(a.slot) > new Date())
    .sort((a, b) => new Date(a.slot) - new Date(b.slot))[0];
  window.__clientCompanyOverview = data.company || null;
  const pendingPay = data.payments.filter(p => p.status === 'pending' && p.type !== 'test_product');

  const upcomingCount = data.appointments.filter(a => ['confirmed', 'held'].includes(a.status) && new Date(a.slot) > new Date()).length;
  app.innerHTML = `
  <div class="client-area">
  <div class="client-area-head">
    <p class="eyebrow">Minha área</p>
    <h1>Olá, ${esc(me.name.split(' ')[0])}</h1>
    <p class="muted">Sua próxima consulta, créditos e agendamento — aqui mesmo, no site da PSI Social.</p>
    <p class="muted small">Quem atende: <strong>Bruna Rafaela Vieira Rocha</strong>, psicóloga · CRP 04/87168 · Sessões online de 50 min, em dias úteis, das 8h às 19h, horário de Brasília.</p>
  </div>
  <nav class="client-tabs" aria-label="Minha área">
    <button type="button" class="client-tab active" data-ux-tab="inicio" aria-current="page" onclick="uxTab(this,'inicio')">Início${pendingPay.length ? ` <span class="client-tab-badge">${pendingPay.length}</span>` : ''}</button>
    <button type="button" class="client-tab" data-ux-tab="agendar" onclick="uxTab(this,'agendar');setClientBookingMode(null)">Agendar consulta</button>
    <button type="button" class="client-tab" data-ux-tab="consultas" onclick="uxTab(this,'consultas')">Minhas consultas${upcomingCount ? ` <span class="client-tab-badge">${upcomingCount}</span>` : ''}</button>
    <button type="button" class="client-tab" data-ux-tab="pagamentos" onclick="uxTab(this,'pagamentos')">Pagamentos e créditos${credits ? ` <span class="client-tab-badge">${credits}</span>` : ''}</button>
    <button type="button" class="client-tab" data-nav="clientProfile">Minha conta</button>
    <button type="button" class="client-tab" data-nav="logout">Sair</button>
  </nav>
  <div class="client-area-main">
  <div data-ux-panel="inicio">

    ${pendingPay.length ? `<section class="card pending-band ux-alert"><div><h2>Pagamento pendente</h2>
      <p class="muted">Conclua para confirmar sua reserva. Não pague duas vezes — se já pagou, toque em verificar.</p></div>
      <div class="pending-list" id="pendingList"></div></section>` : ''}

    <section class="card ux-next ${nextAppt ? '' : 'is-empty'}" aria-label="Próxima consulta">
      <p class="eyebrow">Próxima consulta</p>
      ${nextAppt ? `
        <div class="ux-next-main">
          <div class="ux-next-when"><strong>${fmtTime(nextAppt.slot)}</strong><span>${fmtDayLong(nextAppt.slot)}</span></div>
          <div class="ux-next-info">
            <p class="summary-main">${esc(nextAppt.service)} ${nextAppt.bookingChannel === 'corporate' ? '<span class="badge">Convênio da empresa</span>' : nextAppt.bookingChannel === 'family' ? '<span class="badge">Familiar vinculado</span>' : ''} ${packageBadgeHtml(nextAppt)} ${badge(statusLabel(nextAppt.status), nextAppt.status)}</p>
            <p class="muted">Online, 50 minutos, com <strong>Bruna Rafaela Vieira Rocha</strong>, psicóloga · CRP 04/87168.</p>
            ${nextAppt.sessionLink
              ? `<a class="btn primary btn-lg" href="${esc(nextAppt.sessionLink)}" target="_blank" rel="noopener noreferrer">Entrar na sessão</a>`
              : '<p class="muted small">O link da sessão chega entre 24h e 2h antes, aqui e por e-mail.</p>'}
            ${nextAppt.status === 'held' ? '<p class="small">Reserva aguardando o pagamento da entrada — conclua em Pagamentos pendentes acima para confirmar.</p>'
              : nextAppt.remainingDue ? `<p class="small">Restam <strong>${money(nextAppt.remainingDue)}</strong> antes da consulta.</p><button class="btn primary" onclick="payBalance('${nextAppt.id}')">Pagar saldo restante</button>` : ''}
          </div>
        </div>
        <div class="row-actions ux-next-actions">
          ${rescheduleBtnHtml(nextAppt)}
          <button class="btn danger-outline" data-cancel-appt="${nextAppt.id}" data-service="${esc(nextAppt.service)}" data-slot="${nextAppt.slot}" data-status="${nextAppt.status}" data-price="${nextAppt.price||0}" data-paid="${nextAppt.paidAmount||0}" data-method="${esc(nextAppt.paymentMethod||'')}" data-created="${esc(nextAppt.createdAt||'')}" data-channel="${esc(nextAppt.bookingChannel||'')}" data-employee-amount="${nextAppt.corporate?.employeeAmount||0}" data-company-amount="${nextAppt.corporate?.companyAmount||0}" data-package-id="${esc(nextAppt.packageId||'')}">Cancelar consulta</button>
        </div>
        <p class="muted small">${canRescheduleAppt(nextAppt)
          ? 'Precisa mudar? Remarque online até 24 horas antes, sem perder o pagamento ou crédito.'
          : 'Remarcação online até 24 horas antes. Para mudar com menos antecedência, fale com a clínica.'}</p>`
      : `<h2>Nenhuma consulta marcada</h2>
        <p class="muted">Escolha um dia e horário no calendário. Sessão online de 50 minutos com Bruna Rafaela Vieira Rocha, psicóloga · CRP 04/87168.</p>
        <button type="button" class="btn primary btn-lg" onclick="uxTab(this,'agendar',true)">Ver horários e agendar</button>`}
    </section>

    <div class="grid ux-quick-grid">
      <button type="button" class="card ux-quick" onclick="uxTab(this,'agendar');setClientBookingMode(null)"><span class="ux-quick-icon" aria-hidden="true">▦</span><strong>Agendar consulta</strong><small>Avulsa, pacote quinzenal ou plano</small></button>
      <button type="button" class="card ux-quick" onclick="uxTab(this,'consultas')"><span class="ux-quick-icon" aria-hidden="true">☰</span><strong>Minhas consultas</strong><small>${upcomingCount} futura(s) · ${data.appointments.length} no total</small></button>
      <button type="button" class="card ux-quick" onclick="uxTab(this,'agendar');setClientBookingMode('planos')"><span class="ux-quick-icon" aria-hidden="true">◈</span><strong>Créditos: ${credits}</strong><small>${credits ? 'Use 1 crédito ao agendar' : 'Planos sem mensalidade'}</small></button>
    </div>

    ${testProductCardHtml()}
  </div>

  <div data-ux-panel="agendar" hidden>
    <div class="client-section-head"><h2>Agendar consulta</h2>
    <p class="muted">Primeiro escolha como quer agendar. Plano não é obrigatório${data.company?.membership ? '; convênio da empresa também está disponível' : ''}.</p></div>
    <div id="clientBookingChoice">${bookingChoiceHtml(bookingEntryMode, credits, data.company)}</div>
    <div id="clientPlanSection" hidden>
      <section class="section-clean booking-plans"><h2>Planos de créditos <span class="muted small">(opcional)</span></h2>
      ${planCardsHtml()}</section>
    </div>
    <div id="clientAvulsaSection" hidden>
    <div class="client-section-head"><h2 id="clientBookingSectionTitle">Consulta avulsa: escolha dia e horário</h2>
    <p class="muted">Atendimento em dias úteis, das 8h às 19h, horário de Brasília.</p></div>
    <section class="card booking-cta" id="booking">
      <div>
        <p class="eyebrow">Agendar consulta</p>
        <h2>Veja os horários livres</h2>
        <p class="muted">Sessão online de 50 minutos com <strong>Bruna Rafaela Vieira Rocha</strong>, psicóloga · CRP 04/87168. Horários de Brasília (São Paulo).</p><p class="booking-choice-note" id="clientBookingChannelNote">Você pode agendar <strong>consulta avulsa</strong> ou usar <strong>1 crédito</strong> de plano, se tiver. Plano é opcional.</p>
        <p class="schedule-label">Escolha o atendimento</p>
      <div class="service-chips" id="serviceChoices" role="group" aria-label="Atendimento">
        ${pub.services.map(x => `<button type="button" class="chip ${x === selectedService ? 'selected' : ''}" data-service-choice="${x}" aria-pressed="${x === selectedService}">${x}</button>`).join('')}
      </div>
      ${(data.psychologists || []).length > 1 ? `<label class="psych-select">Profissional
        <select id="psicologo">${data.psychologists.map(x => `<option value="${x.id}" ${x.id === selectedPsychologist ? 'selected' : ''}>${esc(x.name)} · ${esc(x.crp)}</option>`).join('')}</select></label>` : ''}
      </div>
      <div class="booking-cta-actions">
        <button class="btn primary btn-lg" id="openBooking" aria-expanded="false" aria-controls="bookingPanel">Ver horários disponíveis</button>
        ${whatsappLinkHtml('btn whatsapp-btn', 'Ajuda no WhatsApp')}
      </div>
    </section>

    <section class="card booking-panel" id="bookingPanel" hidden aria-label="Horários disponíveis">
      <div class="booking-panel-head">
        <div><h2>Escolha o dia e o horário</h2>
        <p class="muted small" id="psychInfo"></p></div>
        <button class="btn" id="closeBooking" aria-label="Fechar horários">Fechar</button>
      </div>


      <div class="schedule-layout">
        <div class="schedule-calendar">
          <p class="schedule-label" id="calendarLabel">1. Escolha a data</p>
          <div class="calendar-controls">
            <button type="button" class="btn calendar-nav" id="calPrev" aria-label="Mês anterior">‹</button>
            <label class="visually-hidden" for="calMonth">Mês</label>
            <select id="calMonth" aria-label="Mês"></select>
            <label class="visually-hidden" for="calYear">Ano</label>
            <select id="calYear" aria-label="Ano"></select>
            <button type="button" class="btn calendar-nav" id="calNext" aria-label="Próximo mês">›</button>
            <button type="button" class="btn calendar-today" id="calToday">Hoje</button>
          </div>
          <div class="calendar-weekdays" aria-hidden="true"><span>dom</span><span>seg</span><span>ter</span><span>qua</span><span>qui</span><span>sex</span><span>sáb</span></div>
          <div class="calendar-grid" id="calendarGrid" role="group" aria-labelledby="calendarLabel"></div>
          <div class="day-times-bar">
            <p class="day-times-selected" id="selectedDayLabel" role="status"></p>
            <button type="button" class="btn primary" id="showDayTimes">Ver horários do dia</button>
          </div>
          <p class="muted small calendar-legend">Atendimento em dias úteis, com até cerca de 12 meses de antecedência. Escolha a data e toque em “Ver horários do dia”: livres, ocupados e indisponíveis aparecem na grade; só livre marca.</p>
        </div>
        <div class="schedule-times">
          <p class="schedule-label" id="timesTitle">2. Horários do dia</p>
          <div id="timeGroups" aria-live="polite"><p class="muted">Escolha a data no calendário e toque em “Ver horários do dia”.</p></div>
        </div>
      </div>

      <section class="card guest-step-card" id="clientSecondCard" hidden>
        <h2 id="clientSecondTitle">3. Horário da segunda consulta</h2>
        <p class="muted small">A segunda consulta do pacote é <strong>15 dias depois</strong> da primeira. Escolha um horário livre nesse dia — não precisa ser o mesmo horário.</p>
        <div class="guest-times" id="clientSecondTimes" aria-label="Horários da segunda consulta"></div>
      </section>

      <div class="booking-footer" aria-live="polite">
        <div class="booking-chosen">
          <strong id="sumWhen">Nenhum horário escolhido</strong>
          <span class="muted small"><span id="sumService">—</span> · <span id="sumPsych">—</span> · 50 min online</span>
          <span class="muted small">Avulsa: primeira consulta ${money(pub.prices.first)}; demais ${money(pub.prices.follow)} (${money(pub.prices.deposit)} ao agendar + ${money(pub.prices.deposit)} antes). Ou use 1 crédito de plano. Reserva por 10 minutos.</span>
          <label class="booking-recurrence">Repetir<select id="bookRecurrence"><option value="1">Só esta consulta</option><option value="2">A cada 15 dias — 2 consultas</option><option value="3">A cada 15 dias — 3 consultas</option><option value="4">A cada 15 dias — 4 consultas</option><option value="6">A cada 15 dias — 6 consultas</option><option value="8">A cada 15 dias — 8 consultas</option><option value="12">A cada 15 dias — 12 consultas</option></select><span class="muted small">A cada 15 dias usa 1 crédito por consulta. Avulsa é uma por vez.</span></label><span class="error small" id="bookError" role="alert"></span>
        </div>
        <div class="booking-actions">
          <button class="btn primary btn-lg" id="bookPay" disabled>Agendar avulsa e pagar</button>
          ${credits ? `<button class="btn" id="bookCredit" disabled>Usar 1 crédito (${credits} disponíve${credits === 1 ? 'l' : 'is'})</button>` : '<button class="btn" type="button" onclick="setClientBookingMode(\'planos\')">Ver planos de créditos</button>'}
          ${whatsappLinkHtml('btn whatsapp-btn', 'Ajuda no WhatsApp')}
        </div>
      </div>
    </section>
    </div>
  </div>

  <div data-ux-panel="consultas" hidden>
    <div class="client-section-head"><h2>Minhas consultas</h2>
    <p class="muted">${upcomingCount} futura(s) · ${data.appointments.length} registro(s) no total. Remarcar e cancelar ficam em cada consulta futura.</p></div>
    <section class="card ux-list-card">
      ${data.appointments.length ? `<div class="list-rows">${[...data.appointments].sort((a, b) => new Date(b.slot) - new Date(a.slot)).map(a => `
        <div class="list-row">
          <div><strong>${esc(a.service)}</strong> ${a.bookingChannel === 'corporate' ? '<span class="badge">Convênio</span>' : a.bookingChannel === 'family' ? '<span class="badge">Familiar</span>' : ''} ${packageBadgeHtml(a)} ${badge(statusLabel(a.status), a.status)}
          <span class="muted small">${fmtDayLong(a.slot)} · ${fmtTime(a.slot)}${a.remainingDue ? ` · restam ${money(a.remainingDue)}` : ''}${['confirmed','held'].includes(a.status) && new Date(a.slot) > new Date() && !canRescheduleAppt(a) ? ' · remarcação online encerrada (menos de 24h)' : ''}</span></div>
          ${['confirmed','held'].includes(a.status) ? `<div class="row-actions">${a.sessionLink ? `<a class="btn primary" href="${esc(a.sessionLink)}" target="_blank" rel="noopener noreferrer">Entrar na sessão</a>` : ''}${rescheduleBtnHtml(a)}<button class="btn danger-outline" data-cancel-appt="${a.id}" data-service="${esc(a.service)}" data-slot="${a.slot}" data-status="${a.status}" data-price="${a.price||0}" data-paid="${a.paidAmount||0}" data-method="${esc(a.paymentMethod||'')}" data-created="${esc(a.createdAt||'')}" data-channel="${esc(a.bookingChannel||'')}" data-employee-amount="${a.corporate?.employeeAmount||0}" data-company-amount="${a.corporate?.companyAmount||0}" data-package-id="${esc(a.packageId||'')}">Cancelar</button></div>` : ''}
        </div>`).join('')}</div>`
      : '<div class="empty-state"><strong>Nenhuma consulta ainda</strong><p class="muted">Quando você agendar, a consulta aparece aqui.</p></div>'}
    </section>
  </div>

  <div data-ux-panel="pagamentos" hidden>
    <div class="client-section-head"><h2>Pagamentos e créditos</h2>
    <p class="muted">Créditos de plano, pagamentos e contratação — sem mensalidade.</p></div>
    <section class="card summary-card ux-credits">
      <p class="eyebrow">Meus créditos</p>
      <p class="stat">${credits}</p>
      ${data.userPlans.length
        ? data.userPlans.map(p => `<p class="small muted">${esc(p.planName)} · ${p.status === 'active' ? `${p.creditsRemaining}/${p.creditsTotal} créditos · até ${fmtDateOnly(p.expiresAt)}` : p.status === 'review' ? 'em revisão pela clínica (estorno/contestação) — fale com a clínica' : p.status === 'expired' ? 'validade encerrada' : p.status === 'cancelled' ? 'cancelado' : 'aguardando confirmação do pagamento'}</p>`).join('')
        : '<p class="muted small">Nenhum plano ainda. Você pode agendar avulso ou contratar créditos abaixo.</p>'}
    </section>
    <section class="card ux-list-card"><h2>Pagamentos</h2>
      <div class="list-rows" id="paymentRows"><p class="muted">Carregando…</p></div>
    </section>
    <section class="card">
      <h2>Planos de créditos</h2>
      <p class="muted">Contratar plano fica em <strong>Agendar consulta</strong>: lá você escolhe entre consulta avulsa e plano de créditos, sem mensalidade.</p>
      <button type="button" class="btn primary" onclick="uxTab(this,'agendar');setClientBookingMode('planos')">Ver planos em Agendar</button>
    </section>
  </div>

  </div></div>`;
  // Pagamentos (pendentes em destaque + histórico no expansível)
  const payRowsHtml = (await Promise.all(data.payments.map(async p => `
    <div class="list-row"><div><strong>${esc(p.description)}</strong>
    <span class="muted small">${money(p.amount)} · ${statusLabel(p.status)}</span></div>
    <div class="row-actions">${await payButton(p)}</div></div>`))).join('');
  const payEl = document.getElementById('paymentRows');
  if (payEl) payEl.innerHTML = payRowsHtml || '<p class="muted">Nenhum pagamento.</p>';
  const pendEl = document.getElementById('pendingList');
  if (pendEl) pendEl.innerHTML = (await Promise.all(pendingPay.map(async p => `
    <div class="list-row"><div><strong>${esc(p.description)}</strong><span class="muted small">${money(p.amount)}</span></div>
    <div class="row-actions">${await payButton(p)}</div></div>`))).join('');

  // ---- Agendamento: calendário mensal -> horários do dia (sob demanda) ----
  selectedSlot = null; selectedSecondSlot = null;
  const restore = pendingBookingRestore; pendingBookingRestore = null;
  if (restore) {
    if (pub.services.includes(restore.service)) selectedService = restore.service;
    if (restore.psychologistId) selectedPsychologist = restore.psychologistId;
    if (restore.slot && new Date(restore.slot) > new Date()) selectedSlot = restore.slot;
    if (selectedSlot && restore.secondSlot && dayKey(restore.secondSlot) === packageSecondDayKey(selectedSlot)) selectedSecondSlot = restore.secondSlot;
    bookingEntryMode = restore.mode === 'quinzenal' ? 'quinzenal' : 'avulsa'; bookingEntryRequested = true;
    document.querySelectorAll('[data-service-choice]').forEach(x => {
      const on = x.dataset.serviceChoice === selectedService;
      x.classList.toggle('selected', on); x.setAttribute('aria-pressed', String(on));
    });
    const psychSel = document.getElementById('psicologo'); if (psychSel) psychSel.value = selectedPsychologist;
  }
  if (!pub.services.includes(selectedService)) selectedService = pub.services[0];
  const psychs = data.psychologists || [];
  if (!psychs.some(x => x.id === selectedPsychologist)) selectedPsychologist = psychs[0] && psychs[0].id;
  const $ = (id) => document.getElementById(id);
  const MONTH_NAMES = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
  const pad2 = (n) => String(n).padStart(2, '0');
  const keyOf = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
  const parseKey = (key) => { const [y, m, d] = key.split('-').map(Number); return { y, m, d }; };
  const todayKey = dayKey(new Date().toISOString());
  const todayParts = parseKey(todayKey);
  // Janela do servidor (autoritativa); fallback local equivalente.
  const bookingWindow = data.bookingWindow || pub.bookingWindow || (() => {
    const limit = new Date(Date.UTC(todayParts.y, todayParts.m - 1 + 13, 0));
    return { minDate: todayKey, maxDate: keyOf(limit.getUTCFullYear(), limit.getUTCMonth() + 1, limit.getUTCDate()) };
  })();
  const minParts = parseKey(bookingWindow.minDate);
  const maxParts = parseKey(bookingWindow.maxDate);
  const monthIndex = (y, m) => y * 12 + (m - 1);
  const minMonthIdx = monthIndex(minParts.y, minParts.m);
  const maxMonthIdx = monthIndex(maxParts.y, maxParts.m);
  const isHolidayKey = (key) => { const { m, d } = parseKey(key); return (m === 12 && d === 25) || (m === 1 && d === 1); };
  const weekdayOf = (key) => { const { y, m, d } = parseKey(key); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
  const longDateOfKey = (key) => { const { y, m, d } = parseKey(key); return capFirst(new Date(Date.UTC(y, m - 1, d, 15)).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })); };

  // Começa no primeiro dia com horário (ou hoje), já com o calendário aberto nele.
  const firstSlot = ((data.slotsByPsychologist && data.slotsByPsychologist[selectedPsychologist]) || data.slots || [])[0];
  let selectedDay = (restore && restore.date) || (selectedSlot ? dayKey(selectedSlot) : firstSlot ? dayKey(firstSlot) : todayKey);
  if (selectedDay < bookingWindow.minDate) selectedDay = bookingWindow.minDate;
  let calYear = parseKey(selectedDay).y;
  let calMonth = parseKey(selectedDay).m;
  let monthAvailability = {}; // 'YYYY-MM-DD' -> { reason, slots }
  let dayRequestSeq = 0;
  let monthRequestSeq = 0;

  function updateSummary() {
    const psych = psychs.find(x => x.id === selectedPsychologist);
    $('sumService').textContent = selectedService || '—';
    $('sumPsych').textContent = psych ? `${psych.name} · ${psych.crp}` : '—';
    const occ = Number($('bookRecurrence')?.value || 1);
    const packageMode = bookingEntryMode === 'quinzenal';
    $('sumWhen').textContent = selectedSlot
      ? packageMode
        ? selectedSecondSlot
          ? `Pacote quinzenal — 1ª: ${fmtDayLong(selectedSlot)} às ${fmtTime(selectedSlot)} · 2ª: ${fmtDayLong(selectedSecondSlot)} às ${fmtTime(selectedSecondSlot)}`
          : `Pacote quinzenal — 1ª: ${fmtDayLong(selectedSlot)} às ${fmtTime(selectedSlot)} · escolha o horário da 2ª em ${packageSecondDayLong(selectedSlot)}`
        : `${fmtDayLong(selectedSlot)} às ${fmtTime(selectedSlot)}${occ > 1 ? ` · a cada 15 dias (${occ} consultas)` : ''}`
      : 'Nenhum horário escolhido';
    const channelMode = ['corporate','family'].includes(bookingEntryMode);
    $('bookPay').disabled = !selectedSlot || (packageMode && !selectedSecondSlot) || (!channelMode && !packageMode && occ > 1);
    const co = window.__clientCompanyOverview;
    $('bookPay').textContent = bookingEntryMode === 'corporate'
      ? (co?.membership?.employeeAmount > 0 ? `Agendar pelo convênio e pagar ${money(co.membership.employeeAmount)}` : 'Confirmar pelo convênio')
      : bookingEntryMode === 'family' ? (co?.familyBenefit?.price ? `Agendar familiar e pagar ${money(co.familyBenefit.price)}` : 'Agendar como familiar')
      : packageMode ? `Agendar pacote quinzenal e pagar ${money(biweeklyPackageInfo().price)}`
      : occ > 1 ? 'Avulsa: uma por vez' : 'Agendar avulsa e pagar';
    const rec = $('bookRecurrence'); if (rec) rec.disabled = channelMode || packageMode;
    const bookCreditBtn = $('bookCredit'); if (bookCreditBtn) { bookCreditBtn.disabled = packageMode || !selectedSlot || credits < occ; bookCreditBtn.textContent = occ > 1 ? `Usar ${occ} créditos (${credits} disponíveis)` : `Usar 1 crédito (${credits} disponíve${credits === 1 ? 'l' : 'is'})`; }
    const info = $('psychInfo');
    if (info && psych) info.innerHTML = `Com <strong>${esc(psych.name)}</strong>, psicóloga · ${esc(psych.crp)}.`;
  }

  function dayDisabledReason(key) {
    if (key < bookingWindow.minDate) return 'Data passada';
    if (key > bookingWindow.maxDate) return 'Fora do período de agendamento';
    return '';
  }
  function dayNote(key) {
    if (isHolidayKey(key)) return 'Feriado — sem atendimento';
    const wd = weekdayOf(key);
    if (wd === 0 || wd === 6) return 'Fim de semana — sem atendimento';
    const info = monthAvailability[key];
    if (info && !info.slots) return info.reason === 'full' ? 'Sem horários livres neste dia' : 'Sem atendimento neste dia';
    return '';
  }

  function renderCalendar(focusKey = null) {
    // Preserva o foco do teclado: re-renderizar não pode jogar o foco p/ o body.
    if (!focusKey && document.activeElement && document.activeElement.dataset && document.activeElement.dataset.day) {
      focusKey = document.activeElement.dataset.day;
    }
    const idx = monthIndex(calYear, calMonth);
    $('calPrev').disabled = idx <= minMonthIdx;
    $('calNext').disabled = idx >= maxMonthIdx;
    const monthSel = $('calMonth');
    monthSel.innerHTML = MONTH_NAMES.map((name, i) => {
      const m = i + 1;
      const disabled = monthIndex(calYear, m) < minMonthIdx || monthIndex(calYear, m) > maxMonthIdx;
      return `<option value="${m}" ${m === calMonth ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${name}</option>`;
    }).join('');
    const yearSel = $('calYear');
    let years = '';
    for (let y = minParts.y; y <= maxParts.y; y++) years += `<option value="${y}" ${y === calYear ? 'selected' : ''}>${y}</option>`;
    yearSel.innerHTML = years;

    const firstWeekday = new Date(Date.UTC(calYear, calMonth - 1, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(calYear, calMonth, 0)).getUTCDate();
    let cells = '<span class="calendar-blank" aria-hidden="true"></span>'.repeat(firstWeekday);
    for (let d = 1; d <= daysInMonth; d++) {
      const key = keyOf(calYear, calMonth, d);
      const reason = dayDisabledReason(key);
      const info = monthAvailability[key];
      const note = dayNote(key);
      const classes = ['calendar-day',
        key === selectedDay ? 'selected' : '',
        key === todayKey ? 'today' : '',
        info && info.slots ? 'has-slots' : 'no-slots'].filter(Boolean).join(' ');
      cells += `<button type="button" class="${classes}" data-day="${key}" ${reason ? 'disabled' : ''}
        aria-pressed="${key === selectedDay}"
        aria-label="${longDateOfKey(key)}${key === todayKey ? ' (hoje)' : ''}${reason ? ` — ${reason}` : note ? ` — ${note}` : info && info.slots ? ` — ${info.slots} horário(s) livre(s)` : ''}"
        ${reason || note ? `title="${reason || note}"` : ''}>${d}</button>`;
    }
    $('calendarGrid').innerHTML = cells;
    $('calendarGrid').querySelectorAll('[data-day]').forEach(b => b.addEventListener('click', () => selectDay(b.dataset.day)));
    if (focusKey) {
      const target = $('calendarGrid').querySelector(`[data-day="${focusKey}"]:not(:disabled)`);
      if (target) target.focus();
    }
  }

  async function loadMonthAvailability() {
    const seq = ++monthRequestSeq;
    const monthKey = `${calYear}-${pad2(calMonth)}`;
    try {
      const out = await api(`/api/availability/month?month=${monthKey}&psychologistId=${encodeURIComponent(selectedPsychologist || '')}`);
      if (seq !== monthRequestSeq) return;
      monthAvailability = out.days || {};
      renderCalendar();
    } catch (_) {
      if (seq !== monthRequestSeq) return;
      const grid = $('calendarGrid');
      if (grid) grid.innerHTML = '<p class="error calendar-note" role="alert">Não foi possível carregar o calendário.</p><button type="button" class="btn" id="retryMonth">Tentar novamente</button>';
      $('retryMonth')?.addEventListener('click', loadMonthAvailability);
    }
  }

  function setCalendarMonth(y, m, focusKey = null) {
    const idx = Math.min(maxMonthIdx, Math.max(minMonthIdx, monthIndex(y, m)));
    calYear = Math.floor(idx / 12);
    calMonth = (idx % 12) + 1;
    monthAvailability = {};
    renderCalendar(focusKey);
    loadMonthAvailability();
  }

  const REASON_TEXT = {
    weekend: 'Não há atendimento em fins de semana. Escolha um dia útil no calendário.',
    holiday: 'É feriado e não há atendimento neste dia.',
    closed: 'A clínica está fechada neste dia. Escolha outra data no calendário.',
    past: 'Esta data já passou. Escolha uma data a partir de hoje.',
    beyond_horizon: 'Ainda não abrimos agendamentos para esta data. Escolha uma data dentro dos próximos 12 meses.',
    full: 'Todos os horários deste dia já estão ocupados.',
  };

  let timesOpen = false;
  function renderDayBar() {
    const label = $('selectedDayLabel');
    if (label) label.innerHTML = `Dia escolhido: <strong>${esc(longDateOfKey(selectedDay))}</strong>`;
    const btn = $('showDayTimes');
    if (btn) btn.textContent = timesOpen ? 'Atualizar horários do dia' : 'Ver horários do dia';
  }
  function hideDayTimes() {
    dayRequestSeq++;
    timesOpen = false;
    $('timesTitle').textContent = '2. Horários do dia';
    $('timeGroups').innerHTML = '<p class="muted">Toque em “Ver horários do dia” para abrir a grade deste dia.</p>';
    renderDayBar();
  }
  let secondRequestSeq = 0;
  async function loadSecondTimes() {
    const card = $('clientSecondCard'); const box = $('clientSecondTimes');
    if (!card || !box) return;
    if (bookingEntryMode !== 'quinzenal' || !selectedSlot) { card.hidden = true; return; }
    card.hidden = false;
    const secondDay = packageSecondDayKey(selectedSlot);
    $('clientSecondTitle').textContent = `3. Segunda consulta — ${packageSecondDayLong(selectedSlot)}`;
    box.innerHTML = '<p class="muted">Carregando horários…</p>';
    const seq = ++secondRequestSeq;
    try {
      const out = await api(`/api/availability/day?date=${secondDay}&psychologistId=${encodeURIComponent(selectedPsychologist || '')}`);
      if (seq !== secondRequestSeq || !box.isConnected || packageSecondDayKey(selectedSlot) !== secondDay) return;
      const slots = out.slots || [];
      if (selectedSecondSlot && !slots.includes(selectedSecondSlot)) { selectedSecondSlot = null; updateSummary(); }
      const schedule = (out.schedule && out.schedule.length) ? out.schedule
        : [8, 9, 10, 11, 14, 15, 16, 17, 18].map(h => ({ slot: '', hour: h, status: 'indisponivel' }));
      box.innerHTML = daySlotGridHtml(schedule, selectedSecondSlot, 'data-second-slot')
        + (slots.length ? '' : `<p class="muted">Nenhum horário livre em ${esc(packageSecondDayLong(selectedSlot))}. Escolha outra data para a primeira consulta.</p>`);
      box.querySelectorAll('[data-second-slot]').forEach(b => b.addEventListener('click', () => {
        selectedSecondSlot = b.dataset.secondSlot;
        box.querySelectorAll('[data-second-slot]').forEach(x => {
          const on = x === b; x.classList.toggle('selected', on); x.setAttribute('aria-pressed', on);
        });
        updateSummary();
      }));
    } catch (err) {
      if (seq !== secondRequestSeq || !box.isConnected) return;
      box.innerHTML = `<p class="muted">Não foi possível carregar os horários. ${esc(err.message)}</p><button type="button" class="btn" id="retrySecondDay">Tentar de novo</button>`;
      $('retrySecondDay').addEventListener('click', loadSecondTimes);
    }
    updateSummary();
  }
  async function loadDayTimes() {
    timesOpen = true;
    renderDayBar();
    const seq = ++dayRequestSeq;
    const box = $('timeGroups');
    const title = $('timesTitle');
    if (title) title.textContent = `2. Horários de ${longDateOfKey(selectedDay)}`;
    box.innerHTML = '<p class="muted" role="status">Carregando horários…</p>';
    let out;
    try {
      out = await api(`/api/availability/day?date=${selectedDay}&psychologistId=${encodeURIComponent(selectedPsychologist || '')}`);
    } catch (err) {
      if (seq !== dayRequestSeq) return;
      box.innerHTML = `<p class="muted">Não foi possível carregar os horários. ${esc(err.message)}</p>
        <button type="button" class="btn" id="retryDay">Tentar de novo</button>`;
      $('retryDay').addEventListener('click', loadDayTimes);
      return;
    }
    if (seq !== dayRequestSeq) return;
    const slots = out.slots || [];
    if (selectedSlot && !slots.includes(selectedSlot)) { selectedSlot = null; selectedSecondSlot = null; updateSummary(); }
    const schedule = (out.schedule && out.schedule.length)
      ? out.schedule
      : [8, 9, 10, 11, 14, 15, 16, 17, 18].map(h => ({ slot: '', hour: h, status: 'indisponivel' }));
    const label = { livre: 'Livre', ocupado: 'Ocupado', indisponivel: 'Indisponível' };
    const cell = (item) => {
      const free = item.status === 'livre';
      const selected = free && item.slot === selectedSlot;
      return `<button type="button" class="day-slot ${item.status} ${selected ? 'selected' : ''}" ${free ? `data-slot="${esc(item.slot)}"` : 'disabled'} aria-pressed="${selected}" aria-label="${item.hour} horas, ${label[item.status]}"><strong>${esc(fmtTime(item.slot) || `${item.hour}:00`)}</strong><span>${label[item.status]}</span></button>`;
    };
    const next = out.nextAvailableDate;
    box.innerHTML = `<p class="day-slot-legend"><span class="dot livre"></span> Livre <span class="dot ocupado"></span> Ocupado <span class="dot indisponivel"></span> Indisponível</p>
      <section class="day-period"><p class="time-label">Manhã</p><div class="day-slot-grid">${schedule.filter(x => x.hour < 12).map(cell).join('')}</div></section>
      <section class="day-period"><p class="time-label">Tarde</p><div class="day-slot-grid">${schedule.filter(x => x.hour >= 12).map(cell).join('')}</div></section>
      <p class="muted small">Horário de Brasília.</p>
      ${slots.length ? '' : `<div class="empty-state"><strong>Sem horários livres neste dia</strong>
        <p class="muted">${REASON_TEXT[out.reason] || 'Escolha outra data no calendário.'}</p>
        ${next ? `<button type="button" class="btn primary" id="nextAvailableDay">Ver próximo dia disponível: ${longDateOfKey(next)}</button>` : ''}</div>`}`;
    if (!slots.length && next) $('nextAvailableDay').addEventListener('click', () => {
      const p = parseKey(next);
      selectedDay = next; selectedSlot = null;
      setCalendarMonth(p.y, p.m);
      loadDayTimes(); updateSummary();
    });
    box.querySelectorAll('[data-slot]').forEach(b => b.addEventListener('click', () => {
      if (selectedSlot !== b.dataset.slot) selectedSecondSlot = null;
      selectedSlot = b.dataset.slot;
      box.querySelectorAll('[data-slot]').forEach(x => {
        const on = x === b; x.classList.toggle('selected', on); x.setAttribute('aria-pressed', on);
      });
      updateSummary();
      loadSecondTimes();
    }));
  }

  function selectDay(key) {
    selectedDay = key;
    selectedSlot = null; selectedSecondSlot = null;
    renderCalendar(key);
    hideDayTimes();
    updateSummary();
  }
  $('showDayTimes').addEventListener('click', loadDayTimes);
  document.addEventListener('psi-booking-mode', () => { updateSummary(); loadSecondTimes(); });

  $('calPrev').addEventListener('click', () => setCalendarMonth(calYear, calMonth - 1));
  $('calNext').addEventListener('click', () => setCalendarMonth(calYear, calMonth + 1));
  $('calMonth').addEventListener('change', (e) => setCalendarMonth(calYear, Number(e.target.value)));
  $('calYear').addEventListener('change', (e) => setCalendarMonth(Number(e.target.value), calMonth));
  $('calToday').addEventListener('click', () => {
    selectedDay = todayKey; selectedSlot = null;
    setCalendarMonth(todayParts.y, todayParts.m, todayKey);
    hideDayTimes(); updateSummary();
  });
  // Teclado: setas andam entre dias livres; PageUp/PageDown troca o mês.
  $('calendarGrid').addEventListener('keydown', (e) => {
    const current = e.target.closest('[data-day]');
    if (!current) return;
    const deltas = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      setCalendarMonth(calYear, calMonth + (e.key === 'PageDown' ? 1 : -1));
      const first = $('calendarGrid').querySelector('[data-day]:not(:disabled)');
      if (first) first.focus();
      return;
    }
    if (!(e.key in deltas)) return;
    e.preventDefault();
    let key = current.dataset.day;
    for (let i = 0; i < 62; i++) {
      const p = parseKey(key);
      const next = new Date(Date.UTC(p.y, p.m - 1, p.d + deltas[e.key]));
      key = keyOf(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
      if (key < bookingWindow.minDate || key > bookingWindow.maxDate) return;
      if (!dayDisabledReason(key)) break;
    }
    const p = parseKey(key);
    if (p.y !== calYear || p.m !== calMonth) setCalendarMonth(p.y, p.m, key);
    else renderCalendar(key);
  });

  document.querySelectorAll('[data-service-choice]').forEach(b => b.addEventListener('click', () => {
    selectedService = b.dataset.serviceChoice;
    document.querySelectorAll('[data-service-choice]').forEach(x => {
      const on = x === b; x.classList.toggle('selected', on); x.setAttribute('aria-pressed', on);
    });
    updateSummary();
  }));
  const psychSelect = $('psicologo');
  if (psychSelect) psychSelect.addEventListener('change', () => {
    selectedPsychologist = psychSelect.value; selectedSlot = null; selectedSecondSlot = null;
    monthAvailability = {};
    renderCalendar(); loadMonthAvailability(); hideDayTimes(); updateSummary();
  });
  $('bookRecurrence')?.addEventListener('change', updateSummary);
  renderCalendar(); loadMonthAvailability(); hideDayTimes(); updateSummary();
  if (restore && selectedSlot) {
    const panel0 = $('bookingPanel'); if (panel0) panel0.hidden = false;
    loadDayTimes();
    loadSecondTimes();
  }
  const panel = $('bookingPanel');
  const openBtn = $('openBooking');
  openBtn.addEventListener('click', () => {
    const opening = panel.hidden;
    panel.hidden = !opening;
    openBtn.setAttribute('aria-expanded', String(opening));
    openBtn.textContent = opening ? 'Ocultar horários' : 'Ver horários disponíveis';
    if (opening) {
      renderCalendar(); loadMonthAvailability(); renderDayBar(); updateSummary();
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  $('closeBooking').addEventListener('click', () => {
    panel.hidden = true;
    openBtn.setAttribute('aria-expanded', 'false');
    openBtn.textContent = 'Ver horários disponíveis';
    openBtn.focus();
  });

  const book = async (useCredit) => {
    if (!selectedSlot) return toast('Escolha dia e horário.');
    if (bookingEntryMode === 'quinzenal' && !selectedSecondSlot) { loadSecondTimes(); return toast('Escolha também o horário da segunda consulta, 15 dias depois.'); }
    $('bookError').textContent = '';
    $('bookPay').disabled = true; const bc = $('bookCredit'); if (bc) bc.disabled = true;
    try {
      const occ = Number($('bookRecurrence')?.value || 1);
      const channel = ['corporate','family'].includes(bookingEntryMode) ? bookingEntryMode : null;
      const packageMode = bookingEntryMode === 'quinzenal';
      const out = await api('/api/appointments', { method: 'POST', body: JSON.stringify({ service: selectedService, slot: selectedSlot, useCredit: channel || packageMode ? false : useCredit, psychologistId: selectedPsychologist, ...(channel ? { bookingChannel: channel } : {}), ...(packageMode ? { bookingPackage: biweeklyPackageInfo().id, secondSlot: selectedSecondSlot } : {}), ...(!channel && !packageMode && occ > 1 ? { recurrence: 'biweekly', recurrenceOccurrences: occ } : {}) }) });
      toast(out.message || 'Consulta confirmada com crédito!');
      if (out.payment) checkout(out.payment.id); else await views.clientArea();
    } catch (err) {
      $('bookError').textContent = err.message; toast(err.message); updateSummary();
    }
  };
  $('bookPay').onclick = () => book(false);
  const bookCreditBtn2 = $('bookCredit');
  if (bookCreditBtn2) bookCreditBtn2.onclick = async () => {
    if (!selectedSlot) return toast('Escolha dia e horário.');
    const occ = Number($('bookRecurrence')?.value || 1);
    const ok = await confirmModal(occ > 1 ? `Usar ${occ} créditos para confirmar ${occ} consultas de ${selectedService}, a cada 15 dias, começando em ${fmtDayLong(selectedSlot)} às ${fmtTime(selectedSlot)}?` : `Usar 1 crédito para confirmar ${selectedService} em ${fmtDayLong(selectedSlot)} às ${fmtTime(selectedSlot)}?`, { confirmLabel: occ > 1 ? `Usar ${occ} créditos` : 'Usar 1 crédito' });
    if (ok) book(true);
  };
  window.setClientBookingMode(bookingEntryMode);
  if (bookingEntryRequested) {
    bookingEntryRequested = false;
    const tabBtn = document.querySelector('[data-ux-tab="agendar"]');
    if (tabBtn) window.uxTab(tabBtn, 'agendar');
    window.setClientBookingMode(bookingEntryMode);
  }
  hydrateTestProductCards();
}
window.buyPlan = (planId) => {
  const plan = (pub?.plans || []).find(p => p.id === planId);
  if (!plan) return toast('Plano não encontrado. Recarregue a página.');
  let createdPaymentId = null;
  showPaymentTransition({
    title: `Plano ${plan.name} PSI Social (${plan.credits} consultas)`,
    amount: plan.price,
    plan: { name: plan.name, credits: plan.credits, validityLabel: plan.validityLabel, price: plan.price },
  }, null, {
    preview: true,
    title: 'Revisar plano antes de pagar',
    onClose: () => {},
    onContinue: async () => {
      if (!me) {
        try { sessionStorage.setItem('psi_pending_plan', planId); } catch (_) {}
        toast('Crie sua conta ou entre para contratar o plano. Nenhum pedido foi criado. Voltaremos ao plano escolhido.');
        { const ov=document.getElementById('paymentTransition'); if(ov) unmountModal(ov); }
        navigateToView('register');
        return;
      }
      if (!isClientUi()) throw new Error('Entre com uma conta de cliente para contratar um plano.');
      // Só aqui o pedido nasce. Se o checkout falhar depois, a nova
      // tentativa reaproveita o mesmo pagamento pendente, sem duplicar.
      if (!createdPaymentId) {
        const out = await api('/api/plans/purchase', { method: 'POST', body: JSON.stringify({ planId }) });
        createdPaymentId = out.payment.id;
        if (out.reused) toast(out.message);
      }
      const checkoutOut = await api(`/api/payments/${createdPaymentId}/checkout`, { method: 'POST' });
      if (!checkoutOut.initPoint) {
        toast('Pagamento já confirmado.');
        { const ov=document.getElementById('paymentTransition'); if(ov) unmountModal(ov); }
        if (isPureClientUi()) views.clientArea();
        return;
      }
      window.location.href = checkoutOut.initPoint;
    },
  });
};
/* Agenda da psicóloga: por dia (calendário + timeline livre/ocupado),
   próximas/anteriores em lista paginada do servidor, busca/filtros e
   "Adicionar alguém" direto na agenda (paciente manual rápido). */
const psychState = { tab: 'agenda', view: 'day', date: null, q: '', status: '', page: 1, calYear: null, calMonth: null, flash: '' };
const PSYCH_HOURS = [8, 9, 10, 11, 14, 15, 16, 17, 18];
const psychMonthNames = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const psychPad2 = (n) => String(n).padStart(2, '0');
const psychKeyOf = (y, m, d) => `${y}-${psychPad2(m)}-${psychPad2(d)}`;
const psychParseKey = (key) => { const [y, m, d] = String(key).split('-').map(Number); return { y, m, d }; };
const psychLongDate = (key) => { const { y, m, d } = psychParseKey(key); return capFirst(new Date(Date.UTC(y, m - 1, d, 15)).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })); };
const psychAddDays = (key, days) => { const { y, m, d } = psychParseKey(key); const dt = new Date(Date.UTC(y, m - 1, d + days)); return psychKeyOf(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()); };

function psychShell(tab, body) {
  const otherRoles = hasAnyRoleUi(['administrador_geral', 'administrativo', 'rh', 'recepcao']);
  const contextLabel = hasRoleUi('recepcao') ? 'Agenda da recepção' : 'Painel da equipe';
  return `<div class="ux-shell ux-psych">
  ${uxSideNav({ label: 'Minha agenda — psicóloga/o', items: [
    { group: 'Contexto: psicóloga/o' },
    ['agenda', 'Minha agenda', '▦', { active: tab === 'agenda', onclick: "psychologistTab('agenda')" }],
    ['clients', 'Clientes', '☰', { active: tab === 'clients', onclick: "psychologistTab('clients')" }],
    ...(otherRoles ? [{ group: 'Trocar contexto' },
      ['equipe', contextLabel, '⌂', { onclick: "adminTab('overview')" }]] : []),
    ['perfil', 'Minha conta', '◉', { nav: 'profile' }],
    ['sair', 'Sair', '↩', { nav: 'logout' }],
  ], foot: `Perfis: <strong>${esc(roleLabelUi())}</strong>.<br>Somente consultas atribuídas a você neste contexto. Anotações clínicas: só você vê.` })}
  <div class="ux-main">${body}</div></div>`;
}

function psychApptRow(a, { showDate = false } = {}) {
  const due = new Date(a.slot) <= new Date();
  const payBadge = a.manual
    ? badge(a.paymentStatus === 'paid' || (!a.remainingDue && a.paymentStatus !== 'courtesy') ? 'Pago'
      : a.paymentStatus === 'courtesy' ? 'Cortesia' : `Não pago${a.remainingDue ? ' · ' + money(a.remainingDue) : ''}`,
      a.paymentStatus === 'paid' || !a.remainingDue ? 'paid' : 'pending')
    : '';
  return `<article class="psych-row" id="appt-${a.id}">
    <div class="psych-row-time"><strong>${fmtTime(a.slot)}</strong>${showDate ? `<small>${fmtDate(a.slot)}</small>` : '<small>50 min</small>'}</div>
    <div class="psych-row-main">
      <strong>${esc(a.clientName)}</strong>
      <span class="muted small">${esc(a.service)}${a.manual ? ' · Manual' : ''}${a.sessionLink ? ' · link salvo' : ' · sem link'}</span>
      <span class="psych-row-badges">${badge(statusLabel(a.status), a.status)}${payBadge}${badge(a.psychologistDecision === 'accepted' ? 'Aceito por você' : a.psychologistDecision === 'rejected' ? 'Recusado · aguardando reatribuição' : 'Novo · aguardando você confirmar que viu', a.psychologistDecision === 'accepted' ? 'active' : a.psychologistDecision === 'rejected' ? 'cancelled' : 'pending')}</span>
    </div>
    <div class="psych-row-actions">
      ${a.sessionLink ? `<a class="btn" href="${esc(a.sessionLink)}" target="_blank" rel="noopener noreferrer">Abrir link</a>` : ''}
      <button type="button" class="btn" onclick="toggleSessionLink('${a.id}')">${a.sessionLink ? 'Editar link' : 'Link da sessão'}</button>
      ${due && ['confirmed', 'held'].includes(a.status) ? `<button type="button" class="btn" onclick="attendance('${a.id}','completed')">Presença</button>
      <button type="button" class="btn" onclick="attendance('${a.id}','no_show')">Falta</button>` : ''}
      <button type="button" class="btn" onclick="noteFor('${a.id}')">Anotação</button>
      <button type="button" class="btn" data-patient-files="${esc(a.clientId)}" data-patient-name="${esc(a.clientName || 'Paciente')}">Arquivos</button>
      ${!due && ['confirmed', 'held'].includes(a.status) && a.psychologistDecision !== 'accepted' && a.psychologistDecision !== 'rejected' ? `<button type="button" class="btn primary" onclick="decidePsychAppointment('${a.id}','accept')">Aceitar (confirmar que vi)</button><button type="button" class="btn danger-outline" onclick="decidePsychAppointment('${a.id}','reject')">Recusar</button>` : ''}
      ${!due && ['confirmed', 'held'].includes(a.status) && a.psychologistDecision === 'accepted' ? `<button type="button" class="btn" onclick="toggleScheduleRequest('${a.id}')">Solicitar reagendamento</button>` : ''}
    </div>
    <div class="psych-link-edit" id="schedreq-${a.id}" hidden>
      <form onsubmit="submitScheduleRequest(event,'${a.id}')">
        <div class="form-grid">
          <label>Novo horário solicitado (Brasília)
            <input id="schedreq-slot-${a.id}" type="datetime-local" required></label>
          <label>Motivo administrativo (opcional, sem conteúdo clínico)
            <input id="schedreq-reason-${a.id}" maxlength="500" placeholder="Ex.: conflito de agenda"></label>
        </div>
        <p class="muted small">A consulta continua no horário atual até a recepção autorizar. Só após a autorização a mudança vale; a recepção contata o paciente e registra o contato.</p>
        <div class="form-actions"><button type="submit" class="btn primary">Enviar solicitação</button>
        <button type="button" class="btn" onclick="toggleScheduleRequest('${a.id}')">Cancelar</button></div>
      </form>
    </div>
    <div class="psych-link-edit" id="linkbox-${a.id}" hidden>
      <label>Link da sessão (https)
        <span class="password-row"><input id="link-${a.id}" placeholder="Cole o link da videochamada" value="${esc(a.sessionLink || '')}">
        <button type="button" class="btn primary" onclick="saveSession('${a.id}')">Salvar link</button></span>
      </label>
      <p class="muted small">Ao salvar, o paciente com e-mail recebe o link. Envie entre 24h e 2h antes.</p>
    </div>
  </article>`;
}
window.decidePsychAppointment = async (id, decision) => {
  if (!await confirmModal(decision === 'accept' ? 'Aceitar este agendamento atribuído a você?' : 'Recusar este agendamento? A recepção/administrativo será avisada para reatribuir ou cancelar; o horário continua bloqueado até lá.')) return;
  try { const out = await api(`/api/psychologist/appointments/${encodeURIComponent(id)}/decision`, { method:'POST', body:JSON.stringify({ decision }) }); toast(out.message); psychologistDashboard('agenda'); }
  catch (e) { toast(e.message); }
};
window.toggleSessionLink = (id) => {
  const box = document.getElementById('linkbox-' + id);
  if (!box) return;
  box.hidden = !box.hidden;
  if (!box.hidden) document.getElementById('link-' + id)?.focus();
};
window.psychView = (view) => { psychState.view = view; psychState.page = 1; psychologistDashboard('agenda'); };
window.psychPage = (kind, page) => { psychState.page = page; psychologistDashboard('agenda'); };
window.psychSelectDay = (key) => {
  psychState.date = key; psychState.view = 'day'; psychState.page = 1;
  const { y, m } = psychParseKey(key); psychState.calYear = y; psychState.calMonth = m;
  psychologistDashboard('agenda');
};
window.psychCalMonth = (delta) => {
  let { calYear, calMonth } = psychState;
  calMonth += delta;
  if (calMonth < 1) { calMonth = 12; calYear -= 1; }
  if (calMonth > 12) { calMonth = 1; calYear += 1; }
  psychState.calYear = calYear; psychState.calMonth = calMonth;
  psychologistDashboard('agenda');
};
window.psychApplyFilters = () => {
  psychState.q = document.getElementById('psychQ')?.value || '';
  psychState.status = document.getElementById('psychStatus')?.value || '';
  psychState.page = 1;
  psychologistDashboard('agenda');
};
window.psychClearFilters = () => { psychState.q = ''; psychState.status = ''; psychState.page = 1; psychologistDashboard('agenda'); };

async function psychologistDashboard(tab = 'agenda') {
  psychState.tab = tab;
  const todayKey = dayKey(new Date().toISOString());
  if (!psychState.date) psychState.date = todayKey;
  if (!psychState.calYear) { const t = psychParseKey(psychState.date); psychState.calYear = t.y; psychState.calMonth = t.m; }
  if (tab === 'clients' || tab === 'manual') {
    app.innerHTML = psychShell('clients', `
      <div class="ux-page-head"><p class="eyebrow">Área da psicóloga/o</p><h1>Clientes</h1>
      <p class="muted">Clientes atribuídos a você, do site e cadastrados manualmente, numa lista só.</p></div>
      ${await psychologistClientsSection()}`);
    bindManualPatients();
    return;
  }
  if (tab === 'notifications') {
    app.innerHTML = psychShell('notifications', `
      <div class="ux-page-head"><p class="eyebrow">Área da psicóloga/o</p><h1>Notificações</h1>
      <p class="muted">Novos agendamentos, reagendamentos e mensagens do RH.</p></div>
      ${await notificationsPageHtml()}`);
    return;
  }

  const monthKey = `${psychState.calYear}-${psychPad2(psychState.calMonth)}`;
  const params = new URLSearchParams({ month: monthKey, notesPage: '1', notesLimit: '10' });
  if (psychState.view === 'day') {
    params.set('date', psychState.date); params.set('page', '1'); params.set('limit', '100');
  } else {
    params.set('range', psychState.view === 'past' ? 'past' : 'upcoming');
    params.set('page', String(psychState.page)); params.set('limit', '20');
  }
  if (psychState.q) params.set('q', psychState.q);
  if (psychState.status) params.set('status', psychState.status);

  let data; let freeSlots = []; let monthFree = {};
  try {
    data = await api(`/api/psychologist/overview?${params}`);
  } catch (e) {
    app.innerHTML = psychShell('agenda', `<div class="ux-page-head"><h1>Minha agenda</h1></div>${emptyState('Não foi possível carregar', e.message)}`);
    return;
  }
  if (psychState.view === 'day') {
    try {
      const [dayOut, monthOut] = await Promise.all([
        api(`/api/availability/day?date=${psychState.date}&psychologistId=${encodeURIComponent(me.id)}`),
        api(`/api/availability/month?month=${monthKey}&psychologistId=${encodeURIComponent(me.id)}`),
      ]);
      freeSlots = dayOut.slots || [];
      monthFree = monthOut.days || {};
    } catch (_) { freeSlots = []; monthFree = {}; }
  }
  const summary = data.summary || {};
  const next = summary.nextAppointment;
  const dayCounts = data.dayCounts || {};

  // Calendário do mês (seleciona o dia da agenda)
  const firstWeekday = new Date(Date.UTC(psychState.calYear, psychState.calMonth - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(psychState.calYear, psychState.calMonth, 0)).getUTCDate();
  let calCells = '<span class="calendar-blank" aria-hidden="true"></span>'.repeat(firstWeekday);
  for (let d = 1; d <= daysInMonth; d++) {
    const key = psychKeyOf(psychState.calYear, psychState.calMonth, d);
    const count = dayCounts[key] || 0;
    const free = monthFree[key]?.slots;
    const wd = new Date(Date.UTC(psychState.calYear, psychState.calMonth - 1, d)).getUTCDay();
    const classes = ['calendar-day', 'psych-cal-day', key === psychState.date ? 'selected' : '', key === todayKey ? 'today' : '', count ? 'has-appts' : ''].filter(Boolean).join(' ');
    calCells += `<button type="button" class="${classes}" onclick="psychSelectDay('${key}')" aria-pressed="${key === psychState.date}"
      aria-label="${psychLongDate(key)}${key === todayKey ? ' (hoje)' : ''} — ${count} consulta(s)${free != null ? `, ${free} horário(s) livre(s)` : ''}">
      <span>${d}</span>${count ? `<small class="psych-cal-count">${count}</small>` : (wd !== 0 && wd !== 6 && free ? '<small class="psych-cal-free" aria-hidden="true">·</small>' : '')}</button>`;
  }
  const calendarHtml = `<section class="card psych-calendar" aria-label="Calendário da agenda">
    <div class="psych-cal-head">
      <button type="button" class="btn calendar-nav" onclick="psychCalMonth(-1)" aria-label="Mês anterior">‹</button>
      <strong>${capFirst(psychMonthNames[psychState.calMonth - 1])} de ${psychState.calYear}</strong>
      <button type="button" class="btn calendar-nav" onclick="psychCalMonth(1)" aria-label="Próximo mês">›</button>
      <button type="button" class="btn calendar-today" onclick="psychSelectDay('${todayKey}')">Hoje</button>
    </div>
    <div class="calendar-weekdays" aria-hidden="true"><span>dom</span><span>seg</span><span>ter</span><span>qua</span><span>qui</span><span>sex</span><span>sáb</span></div>
    <div class="calendar-grid">${calCells}</div>
    <p class="muted small calendar-legend">Número = consultas no dia. Toque em um dia para ver a agenda dele.</p>
  </section>`;

  // Timeline do dia: horários padrão livres/ocupados + fora do padrão
  let dayHtml = '';
  if (psychState.view === 'day') {
    const appts = [...data.appointments].sort((a, b) => a.slot.localeCompare(b.slot));
    const freeByHour = new Map(freeSlots.map(x => [clinicHour(x), x]));
    const standard = new Set(PSYCH_HOURS);
    const rows = [];
    for (const h of PSYCH_HOURS) {
      const atHour = appts.filter(a => clinicHour(a.slot) === h);
      if (atHour.length) { atHour.forEach(a => rows.push(psychApptRow(a))); continue; }
      const free = freeByHour.get(h);
      const slotIso = free || new Date(`${psychState.date}T${psychPad2(h)}:00:00-03:00`).toISOString();
      const isPast = new Date(slotIso) <= new Date();
      rows.push(`<div class="psych-row psych-row-free ${isPast ? 'is-past' : ''}">
        <div class="psych-row-time"><strong>${psychPad2(h)}:00</strong><small>50 min</small></div>
        <div class="psych-row-main"><strong class="muted">${free && !isPast ? 'Horário livre' : isPast ? 'Horário passado' : 'Indisponível'}</strong>
        <span class="muted small">${free && !isPast ? 'Ninguém agendado neste horário.' : 'Sem consulta neste horário.'}</span></div>
        ${free && !isPast ? `<div class="psych-row-actions"><button type="button" class="btn primary" onclick="openQuickAdd('${free}')">+ Adicionar alguém</button></div>` : ''}
      </div>`);
      if (h === 11) rows.push('<div class="psych-pause" aria-hidden="true">Pausa 12h–14h</div>');
    }
    const offGrid = appts.filter(a => !standard.has(clinicHour(a.slot)));
    if (offGrid.length) {
      rows.push('<h3 class="psych-group-title">Fora dos horários padrão</h3>');
      offGrid.forEach(a => rows.push(psychApptRow(a)));
    }
    const filteredNote = (psychState.q || psychState.status)
      ? `<p class="muted small">Busca/filtro ativo: mostrando ${appts.length} consulta(s) do dia que combinam. Horários livres continuam visíveis.</p>` : '';
    dayHtml = `<section class="card ux-list-card psych-day" aria-label="Agenda do dia">
      <div class="section-head"><div><h2>${psychState.date === todayKey ? 'Hoje' : psychState.date === psychAddDays(todayKey, 1) ? 'Amanhã' : 'Agenda do dia'}</h2>
      <p class="muted">${psychLongDate(psychState.date)} · ${appts.length} consulta(s) · ${freeSlots.length} horário(s) livre(s) · Brasília</p></div>
      <div class="row-actions">
        <button type="button" class="btn" onclick="psychSelectDay('${psychAddDays(psychState.date, -1)}')">‹ Dia anterior</button>
        <button type="button" class="btn" onclick="psychSelectDay('${psychAddDays(psychState.date, 1)}')">Próximo dia ›</button>
        <button type="button" class="btn primary" onclick="openQuickAdd()">+ Adicionar alguém</button>
      </div></div>
      ${filteredNote}
      <div class="psych-timeline">${rows.join('')}</div>
    </section>`;
  }

  // Lista paginada (próximas agrupadas / anteriores)
  let listHtml = '';
  if (psychState.view !== 'day') {
    const appts = data.appointments;
    const groups = [];
    if (psychState.view === 'upcoming') {
      const tomorrowKey = psychAddDays(todayKey, 1);
      const weekEnd = psychAddDays(todayKey, 7);
      const bucket = (a) => { const k = dayKey(a.slot); return k === todayKey ? 'Hoje' : k === tomorrowKey ? 'Amanhã' : k <= weekEnd ? 'Esta semana' : 'Depois'; };
      for (const label of ['Hoje', 'Amanhã', 'Esta semana', 'Depois']) {
        const items = appts.filter(a => bucket(a) === label);
        if (items.length) groups.push(`<h3 class="psych-group-title">${label}</h3><div class="psych-timeline">${items.map(a => psychApptRow(a, { showDate: true })).join('')}</div>`);
      }
    } else if (appts.length) {
      groups.push(`<div class="psych-timeline">${appts.map(a => psychApptRow(a, { showDate: true })).join('')}</div>`);
    }
    listHtml = `<section class="card ux-list-card" aria-label="Lista de consultas">
      <div class="section-head"><div><h2>${psychState.view === 'past' ? 'Consultas anteriores' : 'Próximas consultas'}</h2>
      <p class="muted">Lista paginada — ${data.pagination?.total ?? appts.length} registro(s) no filtro atual.</p></div>
      <button type="button" class="btn primary" onclick="openQuickAdd()">+ Adicionar alguém</button></div>
      ${groups.join('') || emptyState(psychState.q || psychState.status ? 'Nenhuma consulta encontrada' : 'Nenhuma consulta aqui', 'Ajuste a busca/filtros ou adicione alguém pelo botão acima.')}
      ${paginationHtml(data.pagination, 'psychPage', 'agenda', 'consultas')}
    </section>`;
  }

  app.innerHTML = psychShell('agenda', `
    <div class="ux-page-head"><p class="eyebrow">Área da psicóloga</p><h1>Olá, ${esc(me.name.split(' ')[0])}</h1>
    <p class="muted">${esc(me.name)} · ${esc(me.crp || '')} · somente as consultas atribuídas a você.</p></div>
    ${psychState.flash ? `<p class="tool-result manual-flash" role="status">${esc(psychState.flash)}</p>` : ''}

    ${next ? `<section class="card ux-next" aria-label="Próxima consulta">
      <p class="eyebrow">Próxima consulta</p>
      <div class="ux-next-main">
        <div class="ux-next-when"><strong>${fmtTime(next.slot)}</strong><span>${fmtDayLong(next.slot)}</span></div>
        <div class="ux-next-info"><p class="summary-main">${esc(next.clientName)} · ${esc(next.service)}</p>
        <p class="muted small">${next.sessionLink ? 'Link da sessão já salvo.' : 'Ainda sem link da sessão — envie entre 24h e 2h antes.'}</p>
        <div class="row-actions">
          <button type="button" class="btn primary" onclick="psychSelectDay('${dayKey(next.slot)}')">Ver no dia</button>
          ${next.sessionLink ? `<a class="btn" href="${esc(next.sessionLink)}" target="_blank" rel="noopener noreferrer">Abrir link</a>` : ''}
        </div></div>
      </div></section>` : ''}

    <div class="grid ux-kpi-grid" aria-label="Resumo da agenda">
      <button type="button" class="card kpi" onclick="psychSelectDay('${todayKey}')"><span class="muted">Hoje</span><strong>${summary.today ?? 0}</strong><small>consulta(s)</small></button>
      <button type="button" class="card kpi" onclick="psychSelectDay('${psychAddDays(todayKey, 1)}')"><span class="muted">Amanhã</span><strong>${summary.tomorrow ?? 0}</strong><small>consulta(s)</small></button>
      <button type="button" class="card kpi" onclick="psychView('upcoming')"><span class="muted">Próximos 7 dias</span><strong>${summary.week ?? 0}</strong><small>${summary.upcoming ?? 0} futura(s) no total</small></button>
      <div class="card kpi"><span class="muted">Sem link da sessão</span><strong>${summary.withoutLink ?? 0}</strong><small>consultas futuras</small></div>
    </div>

    <div class="toolbar card psych-toolbar">
      <label>Buscar paciente<input id="psychQ" type="search" value="${esc(psychState.q)}" placeholder="Nome do paciente ou atendimento" autocomplete="off"></label>
      <label>Status<select id="psychStatus">
        <option value="">Todos</option>
        ${['confirmed', 'held', 'completed', 'no_show'].map(st => `<option value="${st}" ${st === psychState.status ? 'selected' : ''}>${statusLabel(st)}</option>`).join('')}
      </select></label>
      <label>Data<input id="psychDate" type="date" value="${psychState.date}"></label>
      <div class="row-actions">
        <button type="button" class="btn primary" onclick="psychApplyFilters()">Buscar</button>
        ${(psychState.q || psychState.status) ? '<button type="button" class="btn" onclick="psychClearFilters()">Limpar</button>' : ''}
      </div>
    </div>
    <nav class="tabs ux-view-tabs" aria-label="Visões da agenda">
      <button type="button" class="${psychState.view === 'day' ? 'active' : ''}" onclick="psychView('day')">Por dia</button>
      <button type="button" class="${psychState.view === 'upcoming' ? 'active' : ''}" onclick="psychView('upcoming')">Próximas</button>
      <button type="button" class="${psychState.view === 'past' ? 'active' : ''}" onclick="psychView('past')">Anteriores</button>
    </nav>

    ${psychState.view === 'day' ? `<div class="psych-day-layout">${calendarHtml}${dayHtml}</div>` : listHtml}

  ${notificationsHtml(data.notifications)}
    ${(data.scheduleChangeRequests || []).length ? `<section class="card ux-list-card" aria-label="Solicitações de alteração de horário">
      <div class="section-head"><div><h2>Solicitações de alteração</h2>
      <p class="muted">Status das alterações pedidas por você. Aprovação: recepção, administrativo ou administrador geral.</p></div></div>
      ${(data.scheduleChangeRequests || []).map(r => `<article class="psych-row">
        <div class="psych-row-main"><strong>${esc(r.clientName)} · ${esc(r.service)}</strong>
        <span class="muted small">${fmtDate(r.currentSlot)} → ${fmtDate(r.requestedSlot)}${r.reason ? ' · ' + esc(r.reason) : ''}</span></div>
        <div>${badge(r.status === 'pending' ? 'Aguardando aprovação' : r.status === 'approved' ? 'Aprovada' : 'Recusada', r.status === 'pending' ? 'pending' : r.status === 'approved' ? 'paid' : 'cancelled')}</div>
      </article>`).join('')}
    </section>` : ''}

    <details class="card fold"><summary><span>Minhas anotações clínicas</span><small>${summary.notes ?? data.notes.length} registro(s) · só você vê · mostrando as ${data.notes.length} mais recentes</small></summary>
      ${data.notes.map(n => `<article class="note-item"><p class="muted small">${n.clientName ? `<strong>${esc(n.clientName)}</strong> · ` : ''}${n.service ? esc(n.service) + ' · ' : ''}${n.slot ? 'consulta de ' + fmtDate(n.slot) + ' · ' : ''}anotado em ${fmtDate(n.createdAt)}</p><p>${esc(n.text)}</p></article>`).join('') || '<p class="muted">Nenhuma anotação.</p>'}
    </details>`);
  psychState.flash = '';
  document.getElementById('psychDate')?.addEventListener('change', (e) => { if (e.target.value) psychSelectDay(e.target.value); });
  document.getElementById('psychQ')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); psychApplyFilters(); } });
}

/* "Adicionar alguém": cadastro rápido de paciente externo/manual (reaproveita
   existente por busca ou cria só com nome/contato) + agendamento no dia/horário
   escolhido, com valor e pago/não pago — sem sair da agenda. */
window.openQuickAdd = async (presetSlot = '') => {
  document.getElementById('quickAddModal')?.remove();
  const prices = (pub && pub.prices) || { first: 100, follow: 160 };
  const services = (pub && pub.services) || ['Terapia', 'Ansiedade', 'Depressão', 'Infantil'];
  let selectedPatient = null;
  let freeSlots = [];
  let submitting = false;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay reschedule-overlay';
  overlay.id = 'quickAddModal';
  overlay.innerHTML = `
  <div class="modal-card reschedule-card quick-add-card schedule-modal-card" role="dialog" aria-modal="true" aria-labelledby="quickAddTitle">
    <div class="booking-panel-head">
      <div><p class="eyebrow">Agenda · adicionar</p><h2 id="quickAddTitle">Adicionar alguém</h2>
      <p class="muted small">Paciente externo/manual na sua agenda. Busque quem já existe ou cadastre só com nome, telefone e e-mail.</p></div>
      <button type="button" class="btn" id="qaClose" data-modal-own-close aria-label="Fechar">Fechar</button>
    </div>
    <form id="qaForm" class="schedule-modal-body quick-add-body" autocomplete="off">
      <fieldset><legend>1. Paciente</legend>
        <label>Buscar cliente existente
          <input id="qaSearch" type="search" placeholder="Buscar pelo nome" autocomplete="off"></label>
        <div id="qaResults" class="qa-results" aria-live="polite"></div>
        <p class="muted small" id="qaSelected" hidden></p>
        <div class="form-grid" id="qaNewFields">
          <label>Nome completo<input id="qaName" maxlength="160" autocomplete="name" placeholder="Nome completo"></label>
          <label>Telefone/WhatsApp<input id="qaPhone" type="tel" maxlength="40" autocomplete="tel" placeholder="(00) 00000-0000"></label>
          <label>E-mail<input id="qaEmail" type="email" autocomplete="email" placeholder="paciente@exemplo.com"></label>
        </div>
      </fieldset>
      <fieldset><legend>2. Consulta</legend>
        <div class="form-grid">
          <label>Data<input id="qaDate" type="date" value="${psychState.date}"></label>
          <label>Horário da grade (Brasília)<select id="qaSlot"><option value="">Carregando horários…</option></select></label>
          <label class="check span-2"><input type="checkbox" id="qaSpecificToggle">
            <span>Horário específico fora da grade <span class="muted small">(qualquer hora/minuto, só neste agendamento manual; não abre a grade pública)</span></span></label>
          <label id="qaSpecificRow" hidden>Hora específica (Brasília)<input id="qaSpecificTime" type="time" step="60">
            <span class="muted small">Ex.: 07:35, 12:20 ou 19:40. O sistema confere conflito de 50 minutos.</span></label>
          <label>Atendimento<select id="qaService">${services.map(sv => `<option value="${esc(sv)}">${esc(sv)}</option>`).join('')}</select></label>
          <label>Valor (R$)<input id="qaPrice" type="number" min="0" step="0.01" inputmode="decimal" value="${Number(prices.follow).toFixed(2)}">
            <span class="muted small">Referência: primeira ${money(prices.first)} · demais ${money(prices.follow)}. Pode personalizar.</span></label>
          <label>Pagamento<select id="qaPayStatus">
            <option value="pending">Não pago — pendente</option>
            <option value="paid">Já pago</option>
            <option value="pay_later">Não pago — pagar depois</option>
            <option value="courtesy">Cortesia (sem cobrança)</option>
          </select></label>
          <label>Repetir<select id="qaRecurrence"><option value="1">Só esta consulta</option><option value="2">A cada 15 dias — 2 consultas</option><option value="3">A cada 15 dias — 3 consultas</option><option value="4">A cada 15 dias — 4 consultas</option><option value="6">A cada 15 dias — 6 consultas</option><option value="8">A cada 15 dias — 8 consultas</option><option value="12">A cada 15 dias — 12 consultas</option></select><span class="muted small">Mesmo horário, a cada 15 dias (o dia da semana muda). Valor e status valem por consulta.</span></label>
          <label id="qaPaidAtRow" hidden>Data do pagamento<input id="qaPaidAt" type="date" value="${dayKey(new Date().toISOString())}"></label>
          <label id="qaMethodRow" hidden>Forma (opcional)<select id="qaMethod">
            <option value="">Não informar</option><option value="pix">Pix</option><option value="dinheiro">Dinheiro</option>
            <option value="cartao">Cartão</option><option value="transferencia">Transferência</option><option value="outro">Outro</option></select></label>
          <label class="check span-2" id="qaLinkRow"><input type="checkbox" id="qaGenLink" checked>
            <span>Gerar link de pagamento Mercado Pago <span class="muted small">(se houver e-mail, vai para o paciente; sem e-mail, gere depois na consulta)</span></span></label>
        </div>
      </fieldset>
      <div class="schedule-modal-footer quick-add-footer">
      <div class="booking-chosen"><strong id="qaSummary" aria-live="polite"></strong>
      <span class="error small" id="qaError" role="alert"></span></div>
      <div class="modal-actions">
        <button type="button" class="btn" id="qaCancel">Cancelar</button>
        <button type="submit" class="btn primary btn-lg" id="qaSubmit" disabled>Adicionar à agenda</button>
      </div>
      </div>
    </form>
  </div>`;
  mountModal(overlay);
  const $ = (id) => overlay.querySelector('#' + id);
  const previouslyFocused = document.activeElement;
  const close = () => {
    if (submitting) return;
    unmountModal(overlay);
    document.removeEventListener('keydown', onKeydown);
    if (previouslyFocused && previouslyFocused.isConnected && previouslyFocused.focus) previouslyFocused.focus();
  };
  const onKeydown = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKeydown);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  $('qaClose').addEventListener('click', close);
  $('qaCancel').addEventListener('click', close);

  const qaChosenSlot = () => {
    if (!$('qaSpecificToggle').checked) return $('qaSlot').value;
    const date = $('qaDate').value; const time = $('qaSpecificTime').value;
    return date && time ? new Date(`${date}T${time}:00-03:00`).toISOString() : '';
  };
  const summary = () => {
    const slot = qaChosenSlot();
    const status = $('qaPayStatus').value;
    const who = selectedPatient ? selectedPatient.name : ($('qaName').value.trim() || 'novo paciente');
    const occ = Number($('qaRecurrence')?.value || 1);
    $('qaSummary').textContent = slot
      ? `${who} · ${$('qaService').value} · ${fmtDayLong(slot)} às ${fmtTime(slot)}${occ > 1 ? ` · a cada 15 dias (${occ} consultas)` : ''} · ${status === 'courtesy' ? 'Cortesia' : `${money(Number($('qaPrice').value) || 0)} por consulta${occ > 1 ? ` · total ${money((Number($('qaPrice').value) || 0) * occ)}` : ''}`} · ${MANUAL_PAYMENT_LABELS[status]}`
      : 'Escolha um horário da grade ou informe um horário específico.';
    $('qaSubmit').disabled = submitting || !slot;
  };
  const syncPay = () => {
    const status = $('qaPayStatus').value;
    $('qaPaidAtRow').hidden = status !== 'paid';
    $('qaMethodRow').hidden = status !== 'paid';
    $('qaLinkRow').hidden = !['pending', 'pay_later'].includes(status);
    $('qaPrice').disabled = status === 'courtesy';
    summary();
  };
  async function loadSlots() {
    const date = $('qaDate').value || psychState.date;
    $('qaSlot').innerHTML = '<option value="">Carregando horários…</option>';
    try {
      const out = await api(`/api/availability/day?date=${date}&psychologistId=${encodeURIComponent(me.id)}`);
      freeSlots = out.slots || [];
    } catch (_) { freeSlots = []; }
    $('qaSlot').innerHTML = freeSlots.length
      ? freeSlots.map(x => `<option value="${x}" ${x === presetSlot ? 'selected' : ''}>${fmtTime(x)} — livre</option>`).join('')
      : '<option value="">Sem horários livres neste dia</option>';
    if (presetSlot && freeSlots.includes(presetSlot)) $('qaSlot').value = presetSlot;
    summary();
  }
  let searchTimer = null;
  $('qaSearch').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    if (q.length < 2) { $('qaResults').innerHTML = ''; return; }
    searchTimer = setTimeout(async () => {
      try {
        const out = await api(`/api/psychologist/patients?q=${encodeURIComponent(q)}&page=1&limit=8`);
        const list = out.patients || [];
        $('qaResults').innerHTML = list.length
          ? list.map(pt => `<button type="button" class="qa-result" data-qa-patient="${esc(pt.id)}">
              <strong>${esc(pt.name)}</strong><span class="muted small">${esc(pt.email || 'sem e-mail')}${pt.phone ? ' · ' + esc(pt.phone) : ''}${pt.pendingAmount > 0 ? ` · ${money(pt.pendingAmount)} a receber` : ''}</span></button>`).join('')
          : '<p class="muted small">Nenhum cliente atribuído com esse nome. Cadastre abaixo só com nome, telefone e e-mail.</p>';
        $('qaResults').querySelectorAll('[data-qa-patient]').forEach(btn => btn.addEventListener('click', () => {
          selectedPatient = list.find(pt => String(pt.id) === btn.dataset.qaPatient);
          $('qaSelected').hidden = false;
          $('qaSelected').innerHTML = `Paciente selecionado: <strong>${esc(selectedPatient.name)}</strong> <button type="button" class="link-btn" id="qaClearPatient">trocar / cadastrar novo</button>`;
          $('qaNewFields').hidden = true;
          $('qaResults').innerHTML = '';
          $('qaSearch').value = '';
          $('qaClearPatient').addEventListener('click', () => {
            selectedPatient = null;
            $('qaSelected').hidden = true;
            $('qaNewFields').hidden = false;
            summary();
          });
          summary();
        }));
      } catch (err) { $('qaResults').innerHTML = `<p class="error small">${esc(err.message)}</p>`; }
    }, 300);
  });
  ['qaName', 'qaService', 'qaPrice', 'qaSlot', 'qaSpecificTime'].forEach(id => $(id).addEventListener('input', summary));
  $('qaSpecificToggle').addEventListener('change', () => { $('qaSpecificRow').hidden = !$('qaSpecificToggle').checked; $('qaSlot').disabled = $('qaSpecificToggle').checked; if ($('qaSpecificToggle').checked) $('qaSpecificTime').focus(); summary(); });
  $('qaSlot').addEventListener('change', summary);
  $('qaPayStatus').addEventListener('change', syncPay);
  $('qaRecurrence').addEventListener('change', summary);
  $('qaDate').addEventListener('change', () => { presetSlot = ''; loadSlots(); summary(); });

  $('qaForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = $('qaError');
    const fail = (msg) => { errorEl.textContent = msg; toast(msg); };
    const slot = qaChosenSlot();
    const status = $('qaPayStatus').value;
    const price = status === 'courtesy' ? 0 : Number(String($('qaPrice').value).replace(',', '.')) || 0;
    if (!slot) return fail('Escolha um horário da grade ou informe o horário específico.');
    if (new Date(slot) <= new Date()) return fail('Escolha um horário futuro.');
    if (status !== 'courtesy' && !(price > 0)) return fail('Informe um valor maior que zero ou escolha Cortesia.');
    if (!selectedPatient && $('qaName').value.trim().length < 2) return fail('Busque um paciente existente ou informe o nome do novo paciente.');
    submitting = true;
    errorEl.textContent = '';
    $('qaSubmit').disabled = true;
    $('qaSubmit').textContent = 'Adicionando…';
    try {
      let patient = selectedPatient;
      if (!patient) {
        const created = await api('/api/manual-patients', { method: 'POST', body: JSON.stringify({
          name: $('qaName').value.trim(),
          email: $('qaEmail').value.trim(),
          phone: $('qaPhone').value.trim(),
          assignedPsychologistId: me.id,
        }) });
        patient = created.patient;
        selectedPatient = patient; // se o agendamento falhar, não duplica o cadastro
      }
      const payload = {
        psychologistId: me.id,
        service: $('qaService').value,
        slot, manualSpecificTime: $('qaSpecificToggle').checked, price, amount: price,
        paymentStatus: status,
        ...(Number($('qaRecurrence').value) > 1 ? { recurrence: 'biweekly', recurrenceOccurrences: Number($('qaRecurrence').value) } : {}),
        generatePaymentLink: ['pending', 'pay_later'].includes(status) && $('qaGenLink').checked,
        sendEmail: Boolean(patient.email),
      };
      if (status === 'paid') {
        payload.paidAt = $('qaPaidAt').value;
        payload.paymentMethod = $('qaMethod').value || undefined;
        payload.method = payload.paymentMethod;
      }
      const out = await api(`/api/manual-patients/${encodeURIComponent(patient.id)}/appointments`,
        { method: 'POST', body: JSON.stringify(payload) });
      const linkNote = out.paymentLink ? ' Link de pagamento gerado e enviado/copiável na consulta.' : '';
      psychState.flash = out.message || `${patient.name} adicionado(a) em ${fmtDayLong(slot)} às ${fmtTime(slot)}.`;
      psychState.date = dayKey(slot);
      const { y, m } = psychParseKey(psychState.date);
      psychState.calYear = y; psychState.calMonth = m;
      psychState.view = 'day'; psychState.q = ''; psychState.status = '';
      submitting = false;
      close();
      toast(out.message || 'Paciente adicionado à agenda.');
      await psychologistDashboard('agenda');
    } catch (err) {
      submitting = false;
      $('qaSubmit').textContent = 'Adicionar à agenda';
      summary();
      fail(err.message);
      if (err.status === 409 && !$('qaSpecificToggle').checked) loadSlots();
    }
  });

  syncPay();
  await loadSlots();
  $('qaSearch').focus();
};

window.psychologistTab = (tab) => { if (panelMode) history.pushState(null, '', panelHashFor('dashboard', tab === 'agenda' ? 'psychAgenda' : tab)); psychologistDashboard(tab); };
window.saveSession = async (id) => { try { await api(`/api/psychologist/appointments/${id}`, { method: 'POST', body: JSON.stringify({ sessionLink: document.getElementById('link-' + id).value }) }); toast('Link salvo. Envie ao paciente entre 24h e 2h antes.'); } catch (e) { toast(e.message); } };
window.attendance = async (id, attendance) => { try { await api(`/api/psychologist/appointments/${id}`, { method: 'POST', body: JSON.stringify({ attendance }) }); toast(attendance === 'completed' ? 'Presença registrada.' : 'Falta registrada.'); psychologistDashboard('agenda'); } catch (e) { toast(e.message); } };
window.toggleScheduleRequest = (id) => {
  const box = document.getElementById('schedreq-' + id);
  if (!box) return;
  box.hidden = !box.hidden;
  if (!box.hidden) document.getElementById('schedreq-slot-' + id)?.focus();
};
window.submitScheduleRequest = async (event, id) => {
  event.preventDefault();
  const raw = document.getElementById('schedreq-slot-' + id)?.value || '';
  if (!raw) return toast('Escolha o novo horário solicitado.');
  const requestedSlot = new Date(`${raw}:00-03:00`).toISOString();
  try {
    const out = await api('/api/psychologist/schedule-change-requests', {
      method: 'POST',
      body: JSON.stringify({ appointmentId: id, requestedSlot, reason: document.getElementById('schedreq-reason-' + id)?.value || '' }),
    });
    toast(out.message);
    psychologistDashboard('agenda');
  } catch (e) { toast(e.message); }
};
window.noteFor = async (id) => { const text = await promptModal({ title: 'Anotação clínica', label: 'Visível somente para você', multiline: true, required: true, confirmLabel: 'Salvar anotação' }); if (!text) return; try { await api('/api/psychologist/notes', { method: 'POST', body: JSON.stringify({ appointmentId: id, text }) }); toast('Anotação salva (só você vê).'); psychologistDashboard('agenda'); } catch (e) { toast(e.message); } };

/* ---------- Pacientes manuais (admin + psicóloga) ----------
   Cadastro fora do fluxo de conta do cliente: listar/buscar, criar,
   editar, arquivar e agendar manualmente pelo calendário existente.
   Pagamento: já pago / não pago (pendente ou pagar depois) / cortesia,
   com "Marcar pago" (data, valor, forma opcional) e "Desfazer marcação".
   Defensivo: aceita formatos variados de resposta e mostra erro claro
   se um endpoint ainda não estiver ativo no servidor.
   Endpoints esperados:
     GET    /api/manual-patients[?includeArchived=1]
     POST   /api/manual-patients            { name, phone?, email?, cpf? }
     PATCH  /api/manual-patients/:id        { name, phone?, email?, cpf? }
     POST   /api/manual-patients/:id/archive
     POST   /api/manual-patients/:id/appointments
            { psychologistId, service, slot, price, paymentStatus:
              'paid'|'pending'|'pay_later'|'courtesy',
              generatePaymentLink?, sendEmail?, paidAt?, paymentMethod? }
     POST   /api/manual-appointments/:appointmentId/mark-paid
            { paidAt, amount, paymentMethod?, sendEmail? }
     POST   /api/manual-appointments/:appointmentId/unmark-paid
     POST   /api/manual-appointments/:appointmentId/payment-link { sendEmail? }
     POST   /api/manual-patients/:id/unarchive
   Observações são somente administrativas — nunca conteúdo clínico. */
const manualState = { q: '', includeArchived: false, editingId: null, editingPatient: null, formOpen: false, patients: [], flash: '', markPaidFor: null, page: 1, pagination: null, expandedId: null, permissions: null };
const MANUAL_PAYMENT_LABELS = { paid: 'Pago', pending: 'Não pago · pendente', pay_later: 'Não pago · pagar depois', partially_paid: 'Não pago · parcial', courtesy: 'Cortesia' };
const MANUAL_METHOD_LABELS = { pix: 'Pix', dinheiro: 'Dinheiro', cash: 'Dinheiro', cartao_debito: 'Cartão de débito', cartao_credito: 'Cartão de crédito', cartao: 'Cartão', 'cartão': 'Cartão', card: 'Cartão', transferencia: 'Transferência', 'transferência': 'Transferência', transfer: 'Transferência', boleto: 'Boleto', cheque: 'Cheque', mercadopago: 'Mercado Pago', credit: 'Crédito de plano', outro: 'Outro', other: 'Outro' };
const manualMethodLabel = (v) => MANUAL_METHOD_LABELS[String(v || '').toLowerCase()] || v || '';
const manualTodayKey = () => dayKey(new Date().toISOString());
const manualPatientNotes = (p) => p.notesAdmin || p.adminNotes || p.notes || p.observations || '';
const manualPatientArchived = (p) => p.archived === true || p.status === 'archived' || p.patientStatus === 'archived' || Boolean(p.archivedAt);
const manualApptPrice = (a) => Number(a.price ?? a.amount ?? a.value ?? 0) || 0;
const manualApptSlot = (a) => a.slot || a.startsAt || a.date || '';
function manualPaymentState(a) {
  const raw = String(a.paymentStatus || a.payment_status || '').toLowerCase();
  if (['courtesy', 'cortesia', 'free', 'waived', 'isento'].includes(raw)) return 'courtesy';
  if (['paid', 'pago'].includes(raw)) return 'paid';
  if (['pay_later', 'pagar_depois', 'later'].includes(raw)) return 'pay_later';
  if (['partially_paid', 'parcial'].includes(raw)) return 'partially_paid';
  const price = manualApptPrice(a);
  const paid = Number(a.paidAmount || 0) || 0;
  if (price > 0 && paid >= price) return 'paid';
  if (price === 0 && !['pending', 'pendente', 'unpaid', 'nao_pago'].includes(raw)) return 'courtesy';
  return 'pending';
}
function manualApptRemaining(a) {
  if (manualPaymentState(a) === 'paid' || manualPaymentState(a) === 'courtesy') return 0;
  if (a.remainingDue != null) return Math.max(0, Number(a.remainingDue) || 0);
  return Math.max(0, manualApptPrice(a) - (Number(a.paidAmount || 0) || 0));
}
function normalizeManualPatients(out) {
  let list = [];
  let appts = [];
  if (Array.isArray(out)) list = out;
  else if (out && typeof out === 'object') {
    list = out.patients || out.manualPatients || out.items || out.data || [];
    appts = Array.isArray(out.appointments) ? out.appointments : [];
  }
  if (!Array.isArray(list)) list = [];
  return list.map(p => {
    const own = Array.isArray(p.appointments) ? p.appointments
      : appts.filter(a => String(a.manualPatientId || a.patientId || '') === String(p.id));
    return { ...p, appointments: [...own].sort((x, y) => String(manualApptSlot(y)).localeCompare(String(manualApptSlot(x)))) };
  }).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'));
}
async function fetchManualPatients() {
  const params = new URLSearchParams({
    page: String(manualState.page || 1), limit: '20', includeAppointments: '1',
  });
  if (manualState.includeArchived) params.set('includeArchived', '1');
  if (manualState.q.trim()) params.set('q', manualState.q.trim());
  const out = await api('/api/manual-patients?' + params);
  manualState.patients = normalizeManualPatients(out);
  if (Array.isArray(out.psychologists)) manualState.psychologists = out.psychologists;
  manualState.pagination = out.pagination || { total: manualState.patients.length, page: 1, limit: 20, totalPages: 1 };
  manualState.permissions = out.permissions || null;
  // Compatibilidade: servidor antigo sem consultas embutidas -> detalhe só da página.
  const rawList = Array.isArray(out) ? out : (out.patients || out.manualPatients || []);
  const needsDetail = manualState.patients.filter((pt, i) => !Array.isArray(rawList[i]?.appointments));
  if (needsDetail.length && needsDetail.length === manualState.patients.length) {
    const details = await Promise.allSettled(needsDetail.map(pt =>
      api(`/api/manual-patients/${encodeURIComponent(pt.id)}`)));
    details.forEach((result, i) => {
      if (result.status !== 'fulfilled') return;
      const detail = result.value || {};
      const appts = detail.appointments || detail.patient?.appointments || [];
      if (Array.isArray(appts)) {
        needsDetail[i].appointments = [...appts].sort((x, y) =>
          String(manualApptSlot(y)).localeCompare(String(manualApptSlot(x))));
      }
    });
  }
  return manualState.patients;
}
window.manualPage = async (kind, page) => {
  manualState.page = page;
  await refreshManualPatients();
};
/* Recarrega a área inteira: além da lista, agenda e financeiro são
   buscados de novo ao navegar, então refletem a marcação na hora. */
async function refreshManualPatients() {
  if (me && isPsychologistOnlyUi()) return psychologistDashboard('clients');
  return adminDashboard('clients');
}
async function rerenderManualPatients(focusForm = false) {
  await refreshManualPatients();
  if (focusForm) {
    document.querySelector('#manualPatientForm input[name="name"]')?.focus();
  }
}
function manualMarkPaidFormHtml(p, a) {
  const amount = manualApptRemaining(a) || manualApptPrice(a);
  return `<form class="manual-pay-form" data-manual-pay-form data-patient-id="${esc(p.id)}" data-appt-id="${esc(a.id)}">
    <p><strong>Marcar como pago</strong> <span class="muted small">Confira a data e o valor recebidos. A agenda e o financeiro são atualizados ao confirmar.</span></p>
    <div class="form-grid">
      <label>Data do pagamento<input type="date" name="paidAt" required value="${manualTodayKey()}" max="${manualTodayKey()}"></label>
      <label>Valor pago (R$)<input type="number" name="amount" min="0.01" step="0.01" inputmode="decimal" required value="${amount ? amount.toFixed(2) : ''}"></label>
      <label>Forma de pagamento (opcional)<select name="paymentMethod">
        ${paymentMethodOptionsHtml()}</select></label>
    </div>
    ${p.email ? `<label class="check"><input type="checkbox" name="sendEmail" checked> <span>Enviar e-mail de confirmação para ${esc(p.email)}</span></label>` : ''}
    <p class="error small" data-manual-pay-error role="alert"></p>
    <div class="row-actions">
      <button type="submit" class="btn primary">Confirmar pagamento</button>
      <button type="button" class="btn" data-manual-action="mark-paid-cancel">Cancelar</button>
    </div>
  </form>`;
}
function manualApptHtml(p, a) {
  const state = manualPaymentState(a);
  const price = manualApptPrice(a);
  const remaining = manualApptRemaining(a);
  const cancelled = a.status === 'cancelled';
  const link = a.paymentLink || a.checkoutUrl || a.initPoint || '';
  const paidInfo = state === 'paid'
    ? [a.paidAt ? `em ${fmtDateOnly(a.paidAt)}` : '', manualMethodLabel(a.paymentMethod || a.paidVia || a.method)].filter(Boolean).join(' · ')
    : '';
  const key = `${p.id}:${a.id}`;
  return `<li class="manual-appt">
    <div class="manual-appt-main">
      <strong>${esc(a.service || 'Consulta')}</strong>
      <span class="muted small">${manualApptSlot(a) ? fmtDate(manualApptSlot(a)) : 'Sem data'}${a.psychologistName ? ` · ${esc(a.psychologistName)}` : ''} · ${state === 'courtesy' ? 'Cortesia' : money(price)}${remaining > 0 && remaining !== price ? ` · restam ${money(remaining)}` : ''}</span>
      ${paidInfo ? `<span class="muted small">Pago ${esc(paidInfo)}</span>` : ''}
    </div>
    <div class="manual-appt-side">
      ${badge(MANUAL_PAYMENT_LABELS[state], state === 'paid' ? 'paid' : state === 'courtesy' ? 'courtesy' : 'pending')}
      ${cancelled ? badge('Cancelada', 'cancelled') : ''}
      <div class="row-actions">
        ${!cancelled && ['pending', 'pay_later', 'partially_paid'].includes(state) && (!manualState.permissions || manualState.permissions.canMarkPaid) ? `<button type="button" class="btn primary" data-manual-action="mark-paid-open" data-patient-id="${esc(p.id)}" data-appt-id="${esc(a.id)}">Marcar pago</button>` : ''}
        ${!cancelled && state === 'paid' && hasAnyRoleUi(['administrador_geral', 'psicologo']) ? `<button type="button" class="btn" data-manual-action="unmark" data-patient-id="${esc(p.id)}" data-appt-id="${esc(a.id)}">Desfazer marcação</button>` : ''}
        ${link && state !== 'paid' && !cancelled ? `<button type="button" class="btn" data-manual-action="copy-link" data-link="${esc(link)}">Copiar link de pagamento</button>` : ''}
        ${!cancelled && ['pending', 'pay_later', 'partially_paid'].includes(state) ? `<button type="button" class="btn" data-manual-action="gen-link" data-patient-id="${esc(p.id)}" data-appt-id="${esc(a.id)}">${link ? 'Gerar novo link' : 'Gerar link de pagamento'}</button>` : ''}
        ${!cancelled && hasAnyRoleUi(['administrador_geral', 'recepcao']) ? `<button type="button" class="btn" onclick="editAppointmentPrice('${esc(a.id)}', ${Number(price || 0)}, ${Number(a.paidAmount || 0)})">Editar valor</button>` : ''}
      </div>
    </div>
    ${manualState.markPaidFor === key ? manualMarkPaidFormHtml(p, a) : ''}
  </li>`;
}
function manualPatientCardHtml(p) {
  const archived = manualPatientArchived(p);
  const appts = p.appointments || [];
  const shown = appts.slice(0, 10);
  const expanded = String(manualState.expandedId || '') === String(p.id)
    || (manualState.markPaidFor || '').startsWith(`${p.id}:`);
  const line = [p.cpfMasked ? `CPF ${p.cpfMasked}` : null, fmtPhone(p.phone) || 'Sem telefone', p.email || 'Sem e-mail'].filter(Boolean).join(' · ');
  const next = p.nextAppointmentAt ? fmtDate(p.nextAppointmentAt) : 'Sem próxima consulta';
  return `<article class="patient-row${archived ? ' is-archived' : ''}${expanded ? ' is-open' : ''}">
    <div class="patient-row-main patient-row-phonebook">
      <div class="patient-row-name"><strong>${esc(p.name || 'Sem nome')}</strong>
        <span class="muted small">${esc(line)}</span></div>
      ${archived ? badge('Arquivado', 'inactive') : ''}
      <div class="row-actions patient-row-actions">
        <button type="button" class="btn" data-manual-action="toggle-details" data-id="${esc(p.id)}" aria-expanded="${expanded}">${expanded ? 'Fechar' : 'Detalhes'}</button>
      </div>
    </div>
    ${expanded ? `<div class="patient-row-details">
      <dl class="patient-detail-grid">
        ${(p.cpf || p.cpfMasked) ? `<div><dt>CPF</dt><dd>${esc(p.cpf || p.cpfMasked)}</dd></div>` : ''}
        ${p.birthDate ? `<div><dt>Data de nascimento</dt><dd>${esc(fmtDateOnly(p.birthDate))}${p.age != null ? ` · ${p.age} ano(s)` : ''}</dd></div>` : ''}
        <div><dt>Ativo</dt><dd>${p.active === false || archived ? 'Não' : 'Sim'}</dd></div>
        <div><dt>Telefone</dt><dd>${esc(fmtPhone(p.phone) || 'Não informado')}</dd></div>
        <div><dt>E-mail</dt><dd>${esc(p.email || 'Não informado')}</dd></div>
        ${p.address ? `<div class="span-2"><dt>Endereço</dt><dd>${esc(p.address)}</dd></div>` : ''}
        <div><dt>Próxima consulta</dt><dd>${esc(next)}</dd></div>
        <div><dt>Situação</dt><dd>${archived ? 'Arquivado' : (p.hasLogin || p.linked) ? 'Conta vinculada' : 'Paciente manual'}${p.pendingAmount > 0 ? ` · ${money(p.pendingAmount)} a receber` : ' · sem pendência'}</dd></div>
      </dl>
      <p class="muted small">${p.stats ? `Estatísticas: ${p.stats.total} consulta(s) · ${p.stats.completed} realizada(s) · ${p.stats.noShows} falta(s) · ${p.stats.cancelled} cancelada(s) · ${p.stats.upcoming} futura(s) · ${money(p.stats.totalPaid)} pago · ${money(p.stats.pending)} pendente${p.stats.lastAppointmentAt ? ` · última em ${fmtDate(p.stats.lastAppointmentAt)}` : ''}` : `${p.appointmentsCount || 0} consulta(s)`}${p.assignedPsychologistName ? ` · Psicóloga: ${esc(p.assignedPsychologistName)}` : ''}</p>
      ${manualPatientNotes(p) ? `<p class="manual-notes"><span class="muted small">Observações administrativas</span><br>${esc(manualPatientNotes(p))}</p>` : ''}
      <div class="row-actions">
        ${archived || (manualState.permissions && !manualState.permissions.canSchedule) ? '' : `<button type="button" class="btn primary" data-manual-action="schedule" data-id="${esc(p.id)}">Agendar</button>`}
        ${!manualState.permissions || manualState.permissions.canEdit ? `<button type="button" class="btn" data-manual-action="edit" data-id="${esc(p.id)}">Editar</button>` : ''}
        ${hasAnyRoleUi(['administrador_geral', 'psicologo']) ? `<button type="button" class="btn" data-patient-files="${esc(p.id)}" data-patient-name="${esc(p.name || 'Paciente')}">Arquivos</button>` : ''}
        ${manualState.permissions && !manualState.permissions.canEdit ? '' : archived ? `<button type="button" class="btn" data-manual-action="unarchive" data-id="${esc(p.id)}">Desarquivar</button>`
          : (p.hasLogin || p.linked) ? '' : `<button type="button" class="btn danger-outline" data-manual-action="archive" data-id="${esc(p.id)}">Arquivar</button>`}
      </div>
      ${appts.length ? `<h4 class="manual-appts-title">Consultas (${appts.length})</h4>
        <ul class="manual-appts">${shown.map(a => manualApptHtml(p, a)).join('')}</ul>
        ${appts.length > shown.length ? `<p class="muted small">Mostrando as ${shown.length} consultas mais recentes.</p>` : ''}`
        : `<p class="muted small">${p.appointmentsCount > 0 ? 'Não foi possível carregar as consultas agora. Atualize a página para tentar de novo.' : 'Nenhuma consulta agendada ainda.'}</p>`}
    </div>` : ''}
  </article>`;
}
function manualPatientsListHtml() {
  const q = manualState.q.trim();
  const list = manualState.patients;
  if (!list.length) {
    return emptyState(q ? 'Nenhum paciente encontrado' : 'Nenhum paciente manual ainda',
      q ? 'Ajuste a busca ou cadastre um novo paciente manual pelo botão Novo paciente.' : 'Use o botão Novo paciente para cadastrar quem é atendido fora do fluxo de conta do cliente.');
  }
  return `<p class="muted small">${manualState.pagination?.total ?? list.length} paciente(s)${q ? ` para “${esc(q)}”` : ''} · lista telefônica: nome, telefone e e-mail · detalhes ao clicar</p>
  <div class="patient-list">${list.map(manualPatientCardHtml).join('')}</div>
  ${paginationHtml(manualState.pagination, 'manualPage', 'manual', 'pacientes')}`;
}
function manualPatientFormHtml() {
  const p = manualState.editingPatient
    || (manualState.editingId ? manualState.patients.find(x => String(x.id) === String(manualState.editingId)) : null);
  return `<section class="card manual-form-card form-panel" id="manualPatientFormCard">
    <h3>${p ? `Editar cliente — ${esc(p.name || '')}` : 'Cadastrar cliente'}</h3>
    <p class="muted small">Cadastro manual, sem login/senha: aparece na lista de Clientes como qualquer outro. Se a pessoa depois se cadastrar no site com o mesmo e-mail, o histórico é vinculado automaticamente. Só nome completo, telefone e e-mail.</p>
    <form id="manualPatientForm" class="form-grid" data-patient-id="${p ? esc(p.id) : ''}">
      <label>Nome completo<input name="name" required maxlength="160" autocomplete="name" value="${esc(p?.name || '')}" placeholder="Nome do paciente"></label>
      <label>Telefone/WhatsApp<input name="phone" type="tel" autocomplete="tel" value="${esc(p?.phone || '')}" placeholder="(00) 00000-0000"></label>
      <label>E-mail<input name="email" type="email" autocomplete="email" value="${esc(p?.email || '')}" placeholder="paciente@exemplo.com"></label>
      ${p ? `<label class="check"><input type="checkbox" name="active" ${p.active !== false ? 'checked' : ''}> <span>Paciente ativo</span></label>` : ''}
      <p class="error small span-2" id="manualPatientError" role="alert"></p>
      <div class="row-actions span-2">
        <button type="submit" class="btn primary">${p ? 'Salvar alterações' : 'Cadastrar cliente'}</button>
        <button type="button" class="btn" data-manual-action="cancel-form">Cancelar</button>
      </div>
    </form>
  </section>`;
}
/* Marcar pago / desfazer: tenta o endpoint principal e, só se ele ainda
   não existir (404/405), rotas alternativas equivalentes. */
async function manualPaymentRequest(patientId, apptId, action, payload) {
  const base = `/api/manual-patients/${encodeURIComponent(patientId)}/appointments/${encodeURIComponent(apptId)}`;
  const attempts = [
    () => api(`/api/manual-appointments/${encodeURIComponent(apptId)}/${action}`, { method: 'POST', body: JSON.stringify(payload) }),
    () => api(`${base}/${action}`, { method: 'POST', body: JSON.stringify(payload) }),
    () => api(base, { method: 'PATCH', body: JSON.stringify({ paymentStatus: action === 'mark-paid' ? 'paid' : 'pending', ...payload }) }),
  ];
  let lastError = null;
  for (const attempt of attempts) {
    try { return await attempt(); }
    catch (e) {
      lastError = e;
      if (![404, 405].includes(e.status)) throw e;
    }
  }
  throw new Error(lastError && lastError.status
    ? 'Este recurso ainda não está disponível no servidor. Nada foi alterado — tente novamente mais tarde.'
    : (lastError ? lastError.message : 'Não foi possível concluir.'));
}
function bindManualPatients() {
  // Delegação no documento: formulário e ficha abrem em popup/drawer
  // (fora da lista), então ouvir só na lista perdia salvar/agendar.
  if (document.documentElement.dataset.manualBound) return;
  document.documentElement.dataset.manualBound = '1';
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-manual-action]')) onManualClick(e);
  });
  document.addEventListener('submit', (e) => {
    if (e.target.closest('#manualPatientForm, [data-manual-pay-form]')) onManualSubmit(e);
  });
}

/* Confirmação própria (sem window.confirm, que pode ser bloqueado em
   navegador/iframe e fazia o Arquivar parecer sem efeito). */
function openManualArchiveModal(patient, triggerBtn, unarchive = false) {
  document.getElementById('manualArchiveModal')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'manualArchiveModal';
  const title = unarchive ? 'Desarquivar paciente?' : 'Arquivar paciente?';
  const confirmLabel = unarchive ? 'Sim, desarquivar' : 'Sim, arquivar';
  overlay.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="manualArchiveTitle" aria-describedby="manualArchiveText">
      <p class="eyebrow">Clientes</p>
      <h2 id="manualArchiveTitle">${title}</h2>
      <div id="manualArchiveText" class="modal-details">
        <p><strong>Paciente:</strong> ${esc(patient.name || 'Sem nome')}</p>
        <p class="muted">${unarchive
          ? 'Ele volta para a lista ativa e poderá ser agendado novamente. Consultas e histórico continuam registrados.'
          : 'Ele sai da lista ativa. Consultas e histórico continuam registrados e você pode vê-lo marcando “Mostrar arquivados”.'}</p>
      </div>
      <p class="error small" id="manualArchiveError" role="alert"></p>
      <div class="modal-actions">
        <button type="button" class="btn" id="manualArchiveBack">Voltar</button>
        <button type="button" class="btn ${unarchive ? 'primary' : 'danger'}" id="manualArchiveConfirm">${confirmLabel}</button>
      </div>
    </div>`;
  mountModal(overlay);
  const backBtn = overlay.querySelector('#manualArchiveBack');
  const confirmBtn = overlay.querySelector('#manualArchiveConfirm');
  const errorEl = overlay.querySelector('#manualArchiveError');
  const textEl = overlay.querySelector('#manualArchiveText');
  const previouslyFocused = triggerBtn || document.activeElement;
  let forceConfirm = false;
  const close = () => {
    unmountModal(overlay);
    document.removeEventListener('keydown', onKeydown);
    if (previouslyFocused && previouslyFocused.isConnected && previouslyFocused.focus) previouslyFocused.focus();
  };
  const onKeydown = (e) => { if (e.key === 'Escape' && !confirmBtn.disabled) close(); };
  document.addEventListener('keydown', onKeydown);
  overlay.addEventListener('click', (e) => { if (e.target === overlay && !confirmBtn.disabled) close(); });
  backBtn.addEventListener('click', close);
  confirmBtn.addEventListener('click', async () => {
    confirmBtn.disabled = true; backBtn.disabled = true;
    confirmBtn.textContent = unarchive ? 'Desarquivando…' : 'Arquivando…';
    errorEl.textContent = '';
    try {
      const out = await api(`/api/manual-patients/${encodeURIComponent(patient.id)}/${unarchive ? 'unarchive' : 'archive'}`,
        { method: 'POST', body: JSON.stringify(forceConfirm ? { confirm: true } : {}) });
      // Atualiza a lista local na hora: arquivado some da lista ativa mesmo
      // se a recarga completa demorar/falhar; desarquivado volta como ativo.
      const idx = manualState.patients.findIndex(p => String(p.id) === String(patient.id));
      if (idx >= 0) {
        manualState.patients[idx] = {
          ...manualState.patients[idx],
          ...(out.patient || {}),
          appointments: manualState.patients[idx].appointments || [],
          patientStatus: unarchive ? 'active' : 'archived',
          archivedAt: unarchive ? null : ((out.patient && out.patient.archivedAt) || new Date().toISOString()),
        };
      }
      if (!unarchive) manualState.includeArchived = false;
      manualState.flash = out.message || (unarchive
        ? `Paciente ativo novamente: ${patient.name || ''}.`
        : `Paciente arquivado: ${patient.name || ''}.`);
      close();
      toast(manualState.flash);
      rerenderManualPatients();
      await refreshManualPatients();
    } catch (err) {
      // Consultas futuras: segunda confirmação dentro do mesmo modal.
      if (!unarchive && err.status === 409 && err.code === 'MANUAL_PATIENT_HAS_FUTURE_APPOINTMENTS' && !forceConfirm) {
        forceConfirm = true;
        textEl.innerHTML = `<p><strong>Paciente:</strong> ${esc(patient.name || 'Sem nome')}</p>
          <p class="muted">${esc(err.message)}</p>
          <p class="muted">Arquivar mesmo assim?</p>`;
        confirmBtn.disabled = false; backBtn.disabled = false;
        confirmBtn.textContent = 'Sim, arquivar mesmo assim';
        confirmBtn.focus();
        return;
      }
      errorEl.textContent = err.message || 'Não foi possível concluir. Tente novamente.';
      confirmBtn.disabled = false; backBtn.disabled = false;
      confirmBtn.textContent = forceConfirm ? 'Sim, arquivar mesmo assim' : confirmLabel;
    }
  });
  backBtn.focus();
}

async function onManualClick(e) {
  const btn = e.target.closest('[data-manual-action]');
  if (!btn) return;
  const action = btn.dataset.manualAction;
  const id = btn.dataset.id || '';
  const patient = manualState.patients.find(p => String(p.id) === String(id || btn.dataset.patientId));
  if (action === 'toggle-details') {
    const opening = String(manualState.expandedId || '') !== String(id);
    manualState.expandedId = opening ? id : null;
    rerenderManualPatients();
    if (opening && patient && !patient.cpf) {
      try {
        const out = await api(`/api/manual-patients/${encodeURIComponent(id)}`);
        const idx = manualState.patients.findIndex(x => String(x.id) === String(id));
        if (idx >= 0) manualState.patients[idx] = { ...manualState.patients[idx], ...(out.patient || {}), appointments: out.appointments || manualState.patients[idx].appointments || [] };
        rerenderManualPatients();
      } catch (err) { toast(err.message); }
    }
  } else if (action === 'new') {
    manualState.editingId = null; manualState.editingPatient = null; manualState.formOpen = true; manualState.flash = '';
    rerenderManualPatients(true);
  } else if (action === 'edit') {
    manualState.editingId = id; manualState.editingPatient = patient || null; manualState.flash = '';
    try {
      const out = await api(`/api/manual-patients/${encodeURIComponent(id)}`);
      manualState.editingPatient = { ...(patient || {}), ...(out.patient || {}) };
    } catch (err) { toast(err.message); }
    manualState.formOpen = true;
    rerenderManualPatients(true);
  } else if (action === 'cancel-form') {
    manualState.editingId = null; manualState.editingPatient = null; manualState.formOpen = false;
    rerenderManualPatients();
  } else if (action === 'retry') {
    await refreshManualPatients();
  } else if (action === 'schedule' && patient) {
    openManualScheduleModal(patient);
  } else if (action === 'archive' && patient) {
    openManualArchiveModal(patient, btn);
  } else if (action === 'unarchive' && patient) {
    openManualArchiveModal(patient, btn, true);
  } else if (action === 'mark-paid-open') {
    manualState.markPaidFor = `${btn.dataset.patientId}:${btn.dataset.apptId}`;
    manualState.expandedId = btn.dataset.patientId;
    if (typeof adminState !== 'undefined') adminState.expandedClientId = btn.dataset.patientId;
    manualState.flash = '';
    await rerenderManualPatients();
    document.querySelector('[data-manual-pay-form] input[name="paidAt"]')?.focus();
  } else if (action === 'mark-paid-cancel') {
    manualState.markPaidFor = null;
    rerenderManualPatients();
  } else if (action === 'copy-link') {
    try { await navigator.clipboard.writeText(btn.dataset.link || ''); toast('Link de pagamento copiado.'); }
    catch (_) { toast('Não foi possível copiar. Abra o agendamento e copie o link exibido.'); }
  } else if (action === 'gen-link') {
    const sendEmail = Boolean(patient?.email);
    if (!await confirmModal(`Gerar link de pagamento Mercado Pago para ${patient?.name || 'paciente'}?${sendEmail ? `\n\nO link também será enviado para ${patient.email}.` : '\n\nSem e-mail cadastrado: copie o link gerado e envie pelo canal combinado.'}`)) return;
    btn.disabled = true;
    try {
      const out = await api(`/api/manual-appointments/${encodeURIComponent(btn.dataset.apptId)}/payment-link`,
        { method: 'POST', body: JSON.stringify({ sendEmail }) });
      const link = out.paymentLink || out.initPoint || '';
      if (link) { try { await navigator.clipboard.writeText(link); } catch (_) { /* link fica na lista */ } }
      manualState.flash = (out.message || 'Link de pagamento gerado.') + (link ? ' Link copiado e disponível no botão "Copiar link de pagamento" da consulta.' : '');
      toast('Link de pagamento gerado.');
      await refreshManualPatients();
    } catch (err) { btn.disabled = false; toast(err.message); }
  } else if (action === 'unmark') {
    const appt = patient?.appointments?.find(a => String(a.id) === String(btn.dataset.apptId));
    const viaMp = String(appt?.paymentMethod || '').toLowerCase() === 'mercadopago';
    const when = appt && manualApptSlot(appt) ? ` de ${fmtDate(manualApptSlot(appt))}` : '';
    if (!await confirmModal(`Desfazer a marcação de pago da consulta${when} de ${patient?.name || 'paciente'}?\n\nEla volta para "não pago" e o financeiro e a agenda são atualizados.${viaMp ? '\n\nAtenção: o pagamento foi via Mercado Pago — desfazer aqui não estorna o valor no Mercado Pago.' : ''}`)) return;
    const reason = await promptModal({ title: 'Desfazer marcação de pago', label: 'Motivo (fica na auditoria)', required: true, confirmLabel: 'Desfazer' });
    if (!reason) return;
    btn.disabled = true;
    try {
      const out = await manualPaymentRequest(btn.dataset.patientId, btn.dataset.apptId, 'unmark-paid', { reason });
      manualState.flash = out.message || `Marcação desfeita: a consulta de ${patient?.name || 'paciente'} voltou para não pago. Financeiro e agenda atualizados.`;
      toast('Marcação de pagamento desfeita.');
      await refreshManualPatients();
    } catch (err) { btn.disabled = false; toast(err.message); }
  }
}
async function onManualSubmit(e) {
  const patientForm = e.target.closest('#manualPatientForm');
  const payForm = e.target.closest('[data-manual-pay-form]');
  if (patientForm) {
    e.preventDefault();
    const fd = new FormData(patientForm);
    const payload = {
      name: String(fd.get('name') || '').trim(),
      email: String(fd.get('email') || '').trim(),
      phone: String(fd.get('phone') || '').trim(),
      ...(fd.has('active') || patientForm.dataset.patientId ? { active: fd.get('active') === 'on' } : {}),
    };
    const errorEl = document.getElementById('manualPatientError');
    const submitBtn = patientForm.querySelector('button[type="submit"]');
    if (!payload.name) { if (errorEl) errorEl.textContent = 'Informe o nome do paciente.'; return; }
    if (submitBtn) submitBtn.disabled = true;
    try {
      const editingId = patientForm.dataset.patientId;
      const out = editingId
        ? await api(`/api/manual-patients/${encodeURIComponent(editingId)}`, { method: 'PATCH', body: JSON.stringify(payload) })
        : await api('/api/manual-patients', { method: 'POST', body: JSON.stringify(payload) });
      manualState.flash = out.message || (editingId ? `Cliente atualizado: ${payload.name}.` : `Cliente cadastrado: ${payload.name}.`);
      toast(manualState.flash);
      manualState.editingId = null; manualState.editingPatient = null; manualState.formOpen = false;
      const savedId = out.patient?.id || editingId;
      if (savedId && typeof adminState !== 'undefined') {
        adminState.expandedClientId = savedId; adminState.clientDetail = null;
        adminState.clientQ = ''; adminState.clientOrigin = ''; adminState.clientStatus = ''; adminState.clientPage = 1;
      }
      if (typeof psychClientState !== 'undefined') { psychClientState.q = ''; psychClientState.origin = ''; psychClientState.status = ''; psychClientState.page = 1; }
      await refreshManualPatients();
      if (savedId) { try { await window.toggleClientDetails(savedId, true); } catch (_) {} }
    } catch (err) {
      if (submitBtn) submitBtn.disabled = false;
      if (errorEl) errorEl.textContent = err.message;
      toast(err.message);
    }
    return;
  }
  if (payForm) {
    e.preventDefault();
    const fd = new FormData(payForm);
    const paidAt = String(fd.get('paidAt') || '');
    const amount = Number(String(fd.get('amount') || '').replace(',', '.'));
    const paymentMethod = String(fd.get('paymentMethod') || '');
    const errorEl = payForm.querySelector('[data-manual-pay-error]');
    const patient = manualState.patients.find(p => String(p.id) === String(payForm.dataset.patientId));
    if (!paidAt || !(amount > 0)) {
      if (errorEl) errorEl.textContent = 'Informe a data do pagamento e um valor maior que zero.';
      return;
    }
    const methodText = paymentMethod ? ` via ${manualMethodLabel(paymentMethod)}` : '';
    if (!await confirmModal(`Marcar como pago ${money(amount)}${methodText}, recebido em ${fmtDateOnly(paidAt)}, de ${patient?.name || 'paciente'}?\n\nO financeiro e a agenda são atualizados ao confirmar.`)) return;
    const submitBtn = payForm.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      payForm.dataset.idempotencyKey = payForm.dataset.idempotencyKey
        || (crypto.randomUUID ? crypto.randomUUID() : `markpaid-${Date.now()}-${Math.random()}`);
      const out = await manualPaymentRequest(payForm.dataset.patientId, payForm.dataset.apptId, 'mark-paid',
        { paidAt, amount, paymentMethod: paymentMethod || undefined, method: paymentMethod || undefined,
          idempotencyKey: payForm.dataset.idempotencyKey,
          sendEmail: Boolean(patient?.email) && fd.get('sendEmail') === 'on' });
      manualState.flash = out.message || `Pagamento marcado como pago: ${patient?.name || 'paciente'} · ${money(amount)} em ${fmtDateOnly(paidAt)}${methodText}. Financeiro e agenda atualizados.`;
      toast('Pagamento marcado como pago.');
      manualState.markPaidFor = null;
      await refreshManualPatients();
    } catch (err) {
      if (submitBtn) submitBtn.disabled = false;
      if (errorEl) errorEl.textContent = err.message;
      toast(err.message);
    }
  }
}
/* Agendamento manual: mesmo calendário/horários do fluxo do cliente
   (/api/availability/month|day). Se a disponibilidade não responder
   (ex.: permissão ainda não liberada para a psicóloga), cai para
   escolha manual de data/horário — o servidor valida ao confirmar. */
function openManualScheduleModal(patient) {
  document.getElementById('manualScheduleModal')?.remove();
  const MONTH_NAMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const pad2 = (n) => String(n).padStart(2, '0');
  const keyOf = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
  const parseKey = (key) => { const [y, m, d] = String(key).split('-').map(Number); return { y, m, d }; };
  const todayKey = manualTodayKey();
  const todayParts = parseKey(todayKey);
  const bookingWindow = (pub && pub.bookingWindow) || (() => {
    const limit = new Date(Date.UTC(todayParts.y, todayParts.m - 1 + 13, 0));
    return { minDate: todayKey, maxDate: keyOf(limit.getUTCFullYear(), limit.getUTCMonth() + 1, limit.getUTCDate()) };
  })();
  const minParts = parseKey(bookingWindow.minDate);
  const maxParts = parseKey(bookingWindow.maxDate);
  const monthIndex = (y, m) => y * 12 + (m - 1);
  const minMonthIdx = monthIndex(minParts.y, minParts.m);
  const maxMonthIdx = monthIndex(maxParts.y, maxParts.m);
  const isHolidayKey = (key) => { const { m, d } = parseKey(key); return (m === 12 && d === 25) || (m === 1 && d === 1); };
  const weekdayOf = (key) => { const { y, m, d } = parseKey(key); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
  const longDateOfKey = (key) => { const { y, m, d } = parseKey(key); return capFirst(new Date(Date.UTC(y, m - 1, d, 15)).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })); };
  const psychs = (manualState.psychologists && manualState.psychologists.length) ? manualState.psychologists : ((pub && pub.psychologists) || []);
  const prices = (pub && pub.prices) || { first: 100, follow: 160 };
  let psychologistId = (me && hasRoleUi('psicologo') && psychs.some(p => p.id === me.id)) ? me.id : (psychs[0]?.id || '');
  let selectedDay = todayKey < bookingWindow.minDate ? bookingWindow.minDate : todayKey;
  let calYear = parseKey(selectedDay).y;
  let calMonth = parseKey(selectedDay).m;
  let monthAvailability = {};
  let chosenSlot = null;
  let submitting = false;
  let fallback = false;
  let timesOpen = false;
  let lastPrice = Number(prices.follow) || 160;

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay reschedule-overlay';
  overlay.id = 'manualScheduleModal';
  overlay.innerHTML = `
    <div class="modal-card reschedule-card manual-schedule-card schedule-modal-card" role="dialog" aria-modal="true" aria-labelledby="manualScheduleTitle">
      <div class="booking-panel-head">
        <div>
          <p class="eyebrow">Agendamento manual</p>
          <h2 id="manualScheduleTitle">Agendar para ${esc(patient.name || 'paciente')}</h2>
          <p class="muted small">${patient.email ? esc(patient.email) : 'Sem e-mail cadastrado'}${patient.phone ? ` · ${esc(patient.phone)}` : ''} · sessão online de 50 minutos (horário de Brasília).</p>
        </div>
        <button type="button" class="modal-close-x manual-close-x" id="mpClose" data-modal-own-close aria-label="Fechar agendamento manual">×</button>
      </div>
      <div class="schedule-modal-body manual-schedule-body">
      <section class="schedule-fields manual-step" aria-label="Dados da consulta">
      <p class="schedule-label">1. Profissional, atendimento, valor e pagamento</p>
      <div class="form-grid manual-schedule-fields">
        <label>Psicóloga/o<select id="mpPsych">
          ${psychs.length ? psychs.map(p => `<option value="${esc(p.id)}" ${p.id === psychologistId ? 'selected' : ''}>${esc(p.name)}${p.crp ? ` · ${esc(p.crp)}` : ''}</option>`).join('') : '<option value="">Nenhuma profissional disponível</option>'}
        </select></label>
        <label>Atendimento<select id="mpService"></select></label>
        <label>Valor da consulta (R$)<input id="mpPrice" type="number" min="0" step="0.01" inputmode="decimal" value="${lastPrice.toFixed(2)}">
          <span class="muted small">Primeira ${money(prices.first)} · demais ${money(prices.follow)}. Pode personalizar.</span></label>
        <label>Status do pagamento<select id="mpPayStatus">
          <option value="pending">Não pago — pendente (gerar link)</option>
          <option value="paid">Já pago</option>
          <option value="pay_later">Não pago — pagar depois</option>
          <option value="courtesy">Cortesia (sem cobrança)</option>
        </select></label>
        <label>Repetir<select id="mpRecurrence"><option value="1">Só esta consulta</option><option value="2">A cada 15 dias — 2 consultas</option><option value="3">A cada 15 dias — 3 consultas</option><option value="4">A cada 15 dias — 4 consultas</option><option value="6">A cada 15 dias — 6 consultas</option><option value="8">A cada 15 dias — 8 consultas</option><option value="12">A cada 15 dias — 12 consultas</option></select><span class="muted small">Mesmo horário, a cada 15 dias (o dia da semana muda). Valor e status valem por consulta; link de pagamento automático só da primeira.</span></label>
        <div id="mpPaidFields" class="form-grid span-2" hidden>
          <label>Data do pagamento<input id="mpPaidAt" type="date" value="${todayKey}" max="${todayKey}"></label>
          <label>Forma de pagamento (opcional)<select id="mpMethod">
            ${paymentMethodOptionsHtml()}</select></label>
        </div>
        <label class="span-2">Observações do agendamento (opcional)<textarea id="mpObservations" rows="1" maxlength="1000" placeholder="Observação administrativa (opcional)"></textarea></label>
        <label class="check span-2" id="mpLinkRow"><input type="checkbox" id="mpGenLink" checked>
          <span>Gerar link de pagamento Mercado Pago <span class="muted small">${patient.email
            ? '(o paciente paga pelo link; a confirmação é automática)'
            : '(sem e-mail, o link é gerado depois pelo botão "Gerar link de pagamento" na consulta)'}</span></span></label>
        <label class="check span-2"><input type="checkbox" id="mpSendEmail" ${patient.email ? 'checked' : 'disabled'}>
          <span>${patient.email
            ? `Enviar e-mail para ${esc(patient.email)} <span class="muted small">(confirmação e, se gerado, o link de pagamento)</span>`
            : 'Enviar e-mail <span class="muted small">(indisponível: paciente sem e-mail cadastrado)</span>'}</span></label>
      </div>
      </section>
      <section id="mpScheduleArea" class="schedule-picker manual-step" aria-label="Data e horário">
        <div class="schedule-layout reschedule-layout">
          <div class="schedule-calendar">
            <p class="schedule-label" id="mpCalendarLabel">2. Escolha a data</p>
            <div class="calendar-controls">
              <button type="button" class="btn calendar-nav" id="mpCalPrev" aria-label="Mês anterior">‹</button>
              <label class="visually-hidden" for="mpCalMonth">Mês</label>
              <select id="mpCalMonth" aria-label="Mês"></select>
              <label class="visually-hidden" for="mpCalYear">Ano</label>
              <select id="mpCalYear" aria-label="Ano"></select>
              <button type="button" class="btn calendar-nav" id="mpCalNext" aria-label="Próximo mês">›</button>
              <button type="button" class="btn calendar-today" id="mpCalToday">Hoje</button>
            </div>
            <div class="calendar-weekdays" aria-hidden="true"><span>dom</span><span>seg</span><span>ter</span><span>qua</span><span>qui</span><span>sex</span><span>sáb</span></div>
            <div class="calendar-grid" id="mpCalendarGrid" role="group" aria-labelledby="mpCalendarLabel"></div>
            <p class="muted small calendar-legend">Grade pública em dias úteis. No manual, horário específico pode ser qualquer hora/minuto.</p>
          </div>
          <div class="schedule-times">
            <p class="schedule-label">3. Horários do dia</p>
            <div class="day-times-bar manual-day-bar">
              <p class="day-times-selected" id="mpDaySelected"></p>
              <button type="button" class="btn primary" id="mpShowTimes">Ver horários do dia</button>
            </div>
            <div id="mpTimes" aria-live="polite"><p class="muted small manual-times-hint">Toque em “Ver horários do dia” para ver livres, ocupados e indisponíveis. Só horário livre pode ser marcado.</p></div>
            <label class="check manual-specific-toggle"><input type="checkbox" id="mpSpecificToggle">
              <span>Horário específico fora da grade <span class="muted small">(qualquer hora/minuto neste dia, só no manual; não abre a grade pública)</span></span></label>
            <label id="mpSpecificRow" hidden>Hora específica (Brasília)<input id="mpSpecificTime" type="time" step="60">
              <span class="muted small">Ex.: 07:35, 12:20 ou 19:40. Conflito de 50 minutos é conferido ao confirmar.</span></label>
          </div>
        </div>
      </section>
      </div>
      <div class="reschedule-footer schedule-modal-footer manual-schedule-footer">
        <div class="booking-chosen">
          <strong id="mpSummary">Escolha data e horário</strong>
          <span class="error small" id="mpError" role="alert"></span>
        </div>
        <div class="modal-actions reschedule-actions">
          <button type="button" class="btn" id="mpCancel">Cancelar</button>
          <button type="button" class="btn primary" id="mpSubmit" disabled>Confirmar agendamento</button>
        </div>
      </div>
    </div>`;
  mountModal(overlay);
  const $ = (elId) => overlay.querySelector('#' + elId);
  const previouslyFocused = document.activeElement;
  const close = () => {
    if (submitting) return;
    unmountModal(overlay);
    document.removeEventListener('keydown', onKeydown);
    if (previouslyFocused && previouslyFocused.isConnected && previouslyFocused.focus) previouslyFocused.focus();
  };
  const onKeydown = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKeydown);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  $('mpClose').addEventListener('click', close);
  $('mpCancel').addEventListener('click', close);

  function serviceOptions() {
    const psych = psychs.find(p => p.id === psychologistId);
    const services = (psych && Array.isArray(psych.specialties) && psych.specialties.length)
      ? psych.specialties : ((pub && pub.services) || ['Terapia']);
    const current = $('mpService').value;
    $('mpService').innerHTML = services.map(s => `<option value="${esc(s)}" ${s === current ? 'selected' : ''}>${esc(s)}</option>`).join('');
  }
  function currentPrice() {
    if ($('mpPayStatus').value === 'courtesy') return 0;
    return Number(String($('mpPrice').value || '').replace(',', '.')) || 0;
  }
  function updateSummary() {
    const status = $('mpPayStatus').value;
    const occ = Number($('mpRecurrence')?.value || 1);
    $('mpSummary').textContent = chosenSlot
      ? `${$('mpService').value} · ${fmtDayLong(chosenSlot)} às ${fmtTime(chosenSlot)}${occ > 1 ? ` · a cada 15 dias (${occ} consultas)` : ''} · ${status === 'courtesy' ? 'Cortesia' : `${money(currentPrice())} por consulta${occ > 1 ? ` · total ${money(currentPrice() * occ)}` : ''}`} · ${MANUAL_PAYMENT_LABELS[status]}`
      : 'Escolha data e horário';
    $('mpSubmit').disabled = submitting || !chosenSlot || !psychologistId;
  }
  function syncPaymentFields() {
    const status = $('mpPayStatus').value;
    $('mpPaidFields').hidden = status !== 'paid';
    $('mpLinkRow').hidden = !['pending', 'pay_later'].includes(status);
    const priceInput = $('mpPrice');
    if (status === 'courtesy') {
      if (!priceInput.disabled) lastPrice = Number(String(priceInput.value).replace(',', '.')) || lastPrice;
      priceInput.value = '0.00';
      priceInput.disabled = true;
    } else if (priceInput.disabled) {
      priceInput.disabled = false;
      priceInput.value = lastPrice.toFixed(2);
    }
    updateSummary();
  }
  function dayDisabledReason(key) {
    if (key < bookingWindow.minDate) return 'Data passada';
    if (key > bookingWindow.maxDate) return 'Fora do período de agendamento';
    if (isHolidayKey(key)) return 'Feriado — sem atendimento';
    const wd = weekdayOf(key);
    if (wd === 0 || wd === 6) return 'Fim de semana — sem atendimento';
    const info = monthAvailability[key];
    if (info && !info.slots) return info.reason === 'full' ? 'Sem horários livres neste dia' : 'Sem atendimento neste dia';
    return '';
  }
  function renderCalendar(focusKey = null) {
    if (fallback) return;
    const idx = monthIndex(calYear, calMonth);
    $('mpCalPrev').disabled = submitting || idx <= minMonthIdx;
    $('mpCalNext').disabled = submitting || idx >= maxMonthIdx;
    $('mpCalMonth').innerHTML = MONTH_NAMES.map((name, i) => {
      const mIdx = monthIndex(calYear, i + 1);
      return `<option value="${i + 1}" ${i + 1 === calMonth ? 'selected' : ''} ${mIdx < minMonthIdx || mIdx > maxMonthIdx ? 'disabled' : ''}>${name}</option>`;
    }).join('');
    let years = '';
    for (let y = minParts.y; y <= maxParts.y; y++) years += `<option value="${y}" ${y === calYear ? 'selected' : ''}>${y}</option>`;
    $('mpCalYear').innerHTML = years;
    const daysInMonth = new Date(Date.UTC(calYear, calMonth, 0)).getUTCDate();
    const firstWeekday = new Date(Date.UTC(calYear, calMonth - 1, 1)).getUTCDay();
    let cells = '<span class="calendar-blank" aria-hidden="true"></span>'.repeat(firstWeekday);
    for (let d = 1; d <= daysInMonth; d++) {
      const key = keyOf(calYear, calMonth, d);
      const reason = dayDisabledReason(key);
      const info = monthAvailability[key];
      const classes = ['calendar-day', key === selectedDay ? 'selected' : '', key === todayKey ? 'today' : '', info && info.slots ? 'has-slots' : ''].filter(Boolean).join(' ');
      const hardDisabled = key < bookingWindow.minDate || key > bookingWindow.maxDate;
      cells += `<button type="button" class="${classes}${reason && !hardDisabled ? ' no-slots' : ''}" data-mpday="${key}" ${hardDisabled ? 'disabled' : ''}
        aria-pressed="${key === selectedDay}"
        aria-label="${longDateOfKey(key)}${key === todayKey ? ' (hoje)' : ''}${reason ? ` — ${reason}` : info && info.slots ? ` — ${info.slots} horário(s) livre(s)` : ''}">${d}</button>`;
    }
    $('mpCalendarGrid').innerHTML = cells;
    $('mpCalendarGrid').querySelectorAll('[data-mpday]').forEach(b => b.addEventListener('click', () => selectDay(b.dataset.mpday)));
    if (focusKey) $('mpCalendarGrid').querySelector(`[data-mpday="${focusKey}"]:not(:disabled)`)?.focus();
  }
  function setCalendarMonth(y, m, focusKey = null) {
    const idx = Math.min(maxMonthIdx, Math.max(minMonthIdx, monthIndex(y, m)));
    calYear = Math.floor(idx / 12);
    calMonth = (idx % 12) + 1;
    renderCalendar(focusKey);
    loadMonthAvailability();
  }
  let manualMonthSeq = 0; let manualDaySeq = 0;
  async function loadMonthAvailability() {
    if (fallback || !psychologistId) return;
    const seq = ++manualMonthSeq; const reqMonth = `${calYear}-${pad2(calMonth)}`; const reqPsych = psychologistId;
    try {
      const out = await api(`/api/availability/month?month=${reqMonth}&psychologistId=${encodeURIComponent(reqPsych)}`);
      if (seq !== manualMonthSeq || reqPsych !== psychologistId || !overlay.isConnected) return;
      monthAvailability = out.days || {};
      renderCalendar();
    } catch (e) { if (seq === manualMonthSeq && overlay.isConnected) showFallback(e.message); }
  }
  async function loadDayTimes() {
    if (fallback) return;
    const box = $('mpTimes');
    if (!psychologistId) { box.innerHTML = '<p class="muted">Nenhuma profissional disponível para agendar.</p>'; return; }
    const seq = ++manualDaySeq; const reqDay = selectedDay; const reqPsych = psychologistId;
    box.innerHTML = '<p class="muted">Carregando horários…</p>';
    let out;
    try {
      out = await api(`/api/availability/day?date=${reqDay}&psychologistId=${encodeURIComponent(reqPsych)}`);
    } catch (e) { if (seq === manualDaySeq && overlay.isConnected) showFallback(e.message); return; }
    if (seq !== manualDaySeq || reqDay !== selectedDay || reqPsych !== psychologistId || !overlay.isConnected) return;
    const slots = out.slots || [];
    if (chosenSlot && !$('mpSpecificToggle')?.checked && !slots.includes(chosenSlot)) { chosenSlot = null; updateSummary(); }
    timesOpen = true;
    const showBtn = $('mpShowTimes');
    if (showBtn) showBtn.textContent = 'Atualizar horários do dia';
    const schedule = Array.isArray(out.schedule) && out.schedule.length ? out.schedule
      : [8, 9, 10, 11, 14, 15, 16, 17, 18].map(h => {
          const slot = slots.find(x => clinicHour(x) === h);
          return { slot: slot || '', hour: h, status: slot ? 'livre' : 'indisponivel' };
        });
    const label = { livre: 'Livre', ocupado: 'Ocupado', indisponivel: 'Indisponível' };
    const cell = (item) => {
      const free = item.status === 'livre' && item.slot;
      const selected = free && item.slot === chosenSlot;
      return `<button type="button" class="day-slot ${item.status} ${selected ? 'selected' : ''}" ${free ? `data-mpslot="${esc(item.slot)}"` : 'disabled'} aria-pressed="${selected}" aria-label="${item.hour} horas, ${label[item.status] || item.status}"><strong>${pad2(item.hour)}:00</strong><span>${label[item.status] || item.status}</span></button>`;
    };
    box.innerHTML = `<p class="day-slot-legend"><span class="dot livre"></span> Livre <span class="dot ocupado"></span> Ocupado <span class="dot indisponivel"></span> Indisponível</p>
      <section class="day-period"><p class="time-label">Manhã</p><div class="day-slot-grid">${schedule.filter(x => x.hour < 12).map(cell).join('')}</div></section>
      <section class="day-period"><p class="time-label">Tarde</p><div class="day-slot-grid">${schedule.filter(x => x.hour >= 12).map(cell).join('')}</div></section>
      ${slots.length ? '' : `<div class="empty-state manual-no-times"><strong>Sem horários livres neste dia</strong>
        <p class="muted">Escolha outro dia no calendário.</p>
        ${out.nextAvailableDate ? `<button type="button" class="btn primary" id="mpNextDay">Ir para ${longDateOfKey(out.nextAvailableDate)}</button>` : ''}</div>`}
      <p class="muted small">Horário de Brasília. Só horários livres podem ser marcados.</p>`;
    const next = $('mpNextDay');
    if (next) next.addEventListener('click', () => {
      const p = parseKey(out.nextAvailableDate);
      selectedDay = out.nextAvailableDate; chosenSlot = null;
      setCalendarMonth(p.y, p.m);
      updateDayBar(); loadDayTimes(); updateSummary();
    });
    box.querySelectorAll('[data-mpslot]').forEach(b => b.addEventListener('click', () => {
      chosenSlot = b.dataset.mpslot;
      box.querySelectorAll('[data-mpslot]').forEach(x => {
        const on = x === b;
        x.classList.toggle('selected', on);
        x.setAttribute('aria-pressed', on);
      });
      updateSummary();
    }));
  }
  function updateDayBar() {
    const el = $('mpDaySelected');
    if (el) el.innerHTML = `Dia escolhido: <strong>${longDateOfKey(selectedDay)}</strong>`;
    const btn = $('mpShowTimes');
    if (btn) btn.textContent = timesOpen ? 'Atualizar horários do dia' : 'Ver horários do dia';
  }
  function syncSpecificSlot() {
    if (!$('mpSpecificToggle')?.checked) return;
    const time = $('mpSpecificTime')?.value;
    chosenSlot = time ? new Date(`${selectedDay}T${time}:00-03:00`).toISOString() : null;
    updateSummary();
  }
  function resetTimes() {
    manualDaySeq++;
    chosenSlot = null;
    timesOpen = false;
    const box = $('mpTimes');
    if (box) box.innerHTML = '<p class="muted small manual-times-hint">Toque em “Ver horários do dia” para ver livres, ocupados e indisponíveis. Só horário livre pode ser marcado.</p>';
    updateDayBar();
    updateSummary();
    syncSpecificSlot();
  }
  function selectDay(key) {
    selectedDay = key;
    renderCalendar(key);
    resetTimes();
  }
  function showFallback(reason) {
    if (fallback) return;
    fallback = true;
    chosenSlot = null;
    $('mpScheduleArea').innerHTML = `<div class="empty-state manual-fallback">
      <strong>Calendário indisponível agora</strong>
      <p class="muted">Não foi possível carregar os horários livres${reason ? ` (${esc(reason)})` : ''}. Escolha a data e qualquer horário específico — o servidor confere conflito ao agendar. Isso não abre a grade pública.</p>
      <div class="form-grid">
        <label>Data<input type="date" id="mpFallbackDate" min="${bookingWindow.minDate}" max="${bookingWindow.maxDate}" value="${selectedDay}"></label>
        <label>Horário específico (Brasília)<input type="time" id="mpFallbackTime" step="60">
          <span class="muted small">Qualquer hora/minuto; o servidor confere conflito.</span></label>
      </div></div>`;
    const syncFallbackSlot = () => {
      const date = $('mpFallbackDate').value;
      const time = $('mpFallbackTime').value;
      selectedDay = date || selectedDay;
      chosenSlot = date && time ? new Date(`${date}T${time}:00-03:00`).toISOString() : null;
      updateSummary();
    };
    $('mpFallbackDate').addEventListener('change', syncFallbackSlot);
    $('mpFallbackTime').addEventListener('change', syncFallbackSlot);
    updateSummary();
  }
  function showResult(out, payload) {
    const link = out.paymentLink || out.checkoutUrl || out.initPoint || out.link
      || out.payment?.initPoint || out.payment?.checkoutUrl || out.payment?.paymentLink
      || out.appointment?.paymentLink || out.appointment?.checkoutUrl || '';
    const emailSent = out.emailSent ?? out.emailed ?? out.email?.sent ?? (out.emailStatus === 'not_sent' ? false : null);
    const status = payload.paymentStatus;
    const card = overlay.querySelector('.manual-schedule-card');
    card.innerHTML = `
      <p class="eyebrow">Agendamento manual</p>
      <h2>${payload.recurrenceOccurrences > 1 ? 'Consultas agendadas' : 'Consulta agendada'}</h2>
      <div class="modal-details">
        <p><strong>${esc(patient.name || 'Paciente')}</strong> · ${esc(payload.service)}</p>
        <p>${fmtDayLong(payload.slot)} às ${fmtTime(payload.slot)} (Brasília)${payload.recurrenceOccurrences > 1 ? ` · a cada 15 dias, ${payload.recurrenceOccurrences} consultas` : ''}</p>
        ${Array.isArray(out.appointments) && out.appointments.length > 1 ? `<p class="muted">Datas: ${out.appointments.map(a => esc(fmtDate(a.slot))).join(' · ')}</p>` : ''}
        <p>${status === 'courtesy' ? 'Cortesia — sem cobrança' : `${money(payload.price)} por consulta${payload.recurrenceOccurrences > 1 ? ` · total ${money(payload.price * payload.recurrenceOccurrences)}` : ''} · ${MANUAL_PAYMENT_LABELS[status]}`}</p>
        ${out.message ? `<p class="muted">${esc(out.message)}</p>` : ''}
        ${payload.sendEmail && patient.email ? `<p class="muted">${emailSent === false
          ? `O e-mail para ${esc(patient.email)} não pôde ser enviado agora — avise o paciente por outro canal.`
          : `E-mail enviado para ${esc(patient.email)}${link ? ' com o link de pagamento' : ''}.`}</p>` : ''}
        ${['pending', 'pay_later'].includes(status) && payload.generatePaymentLink && !link ? `<p class="muted">${out.paymentLinkError?.error
          ? `Não foi possível gerar o link agora: ${esc(out.paymentLinkError.error)} Use o botão "Gerar link de pagamento" na consulta para tentar de novo.`
          : 'O link de pagamento não veio na resposta do servidor. Use o botão "Gerar link de pagamento" na consulta.'}</p>` : ''}
      </div>
      ${link ? `<div class="manual-link-box">
        <label>Link de pagamento Mercado Pago<input id="mpResultLink" readonly value="${esc(link)}"></label>
        <div class="row-actions">
          <button type="button" class="btn primary" id="mpCopyLink">Copiar link</button>
          <a class="btn" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Abrir link</a>
        </div>
        <p class="muted small">Envie este link ao paciente. Quando ele pagar, a confirmação é automática e a consulta passa para "Pago".</p>
      </div>` : ''}
      <div class="modal-actions">
        <button type="button" class="btn primary" id="mpResultClose">Concluir</button>
      </div>`;
    const copyBtn = $('mpCopyLink');
    if (copyBtn) copyBtn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(link); toast('Link de pagamento copiado.'); }
      catch (_) { $('mpResultLink')?.select(); toast('Selecione e copie o link exibido.'); }
    });
    $('mpResultClose').addEventListener('click', async () => {
      submitting = false;
      close();
      manualState.flash = `Consulta agendada para ${patient.name || 'paciente'} em ${fmtDate(payload.slot)} · ${MANUAL_PAYMENT_LABELS[status]}. Agenda e financeiro atualizados.`;
      await refreshManualPatients();
    });
    $('mpResultClose').focus();
  }

  $('mpPsych').addEventListener('change', (e) => {
    psychologistId = e.target.value;
    chosenSlot = null;
    monthAvailability = {};
    serviceOptions();
    if (!fallback) { renderCalendar(); loadMonthAvailability(); resetTimes(); }
    updateSummary();
  });
  $('mpService').addEventListener('change', updateSummary);
  $('mpPrice').addEventListener('input', updateSummary);
  $('mpPayStatus').addEventListener('change', syncPaymentFields);
  $('mpRecurrence').addEventListener('change', updateSummary);
  $('mpCalPrev').addEventListener('click', () => setCalendarMonth(calYear, calMonth - 1));
  $('mpCalNext').addEventListener('click', () => setCalendarMonth(calYear, calMonth + 1));
  $('mpCalMonth').addEventListener('change', (e) => setCalendarMonth(calYear, Number(e.target.value)));
  $('mpCalYear').addEventListener('change', (e) => setCalendarMonth(Number(e.target.value), calMonth));
  $('mpCalToday').addEventListener('click', () => {
    selectedDay = todayKey < bookingWindow.minDate ? bookingWindow.minDate : todayKey;
    chosenSlot = null;
    const p = parseKey(selectedDay);
    setCalendarMonth(p.y, p.m, selectedDay);
    resetTimes();
  });
  $('mpSubmit').addEventListener('click', async () => {
    const errorEl = $('mpError');
    const status = $('mpPayStatus').value;
    const price = currentPrice();
    const fail = (msg) => { errorEl.textContent = msg; toast(msg); };
    if (!psychologistId) return fail('Escolha a psicóloga/o responsável.');
    if (!chosenSlot) return fail('Escolha a data e o horário da consulta.');
    if (new Date(chosenSlot) <= new Date()) return fail('Escolha um horário futuro.');
    if (status !== 'courtesy' && !(price > 0)) return fail('Informe um valor maior que zero ou escolha Cortesia.');
    if (status === 'paid' && !$('mpPaidAt').value) return fail('Informe a data em que o pagamento foi recebido.');
    const payload = {
      psychologistId,
      service: $('mpService').value,
      slot: chosenSlot,
      manualSpecificTime: Boolean(fallback || $('mpSpecificToggle')?.checked),
      price,
      amount: price,
      paymentStatus: status,
      ...(Number($('mpRecurrence').value) > 1 ? { recurrence: 'biweekly', recurrenceOccurrences: Number($('mpRecurrence').value) } : {}),
      generatePaymentLink: ['pending', 'pay_later'].includes(status) && $('mpGenLink').checked,
      sendEmail: Boolean(patient.email) && $('mpSendEmail').checked,
      paidOnSpot: status === 'paid', observations: $('mpObservations')?.value || '',
      paymentMethod: $('mpMethod')?.value || undefined, method: $('mpMethod')?.value || undefined,
    };
    if (status === 'paid') {
      payload.paidAt = $('mpPaidAt').value;
      payload.paymentMethod = $('mpMethod').value || undefined;
      payload.method = payload.paymentMethod;
    }
    submitting = true;
    errorEl.textContent = '';
    $('mpSubmit').disabled = true;
    $('mpSubmit').textContent = 'Agendando…';
    try {
      const out = await api(`/api/manual-patients/${encodeURIComponent(patient.id)}/appointments`,
        { method: 'POST', body: JSON.stringify(payload) });
      toast(out.message || 'Consulta agendada.');
      showResult(out || {}, payload);
    } catch (err) {
      submitting = false;
      $('mpSubmit').textContent = 'Confirmar agendamento';
      updateSummary();
      fail(err.message);
      if (err.status === 409 && !fallback) loadDayTimes();
    }
  });

  $('mpSpecificToggle')?.addEventListener('change', () => {
    $('mpSpecificRow').hidden = !$('mpSpecificToggle').checked;
    if ($('mpSpecificToggle').checked) { syncSpecificSlot(); $('mpSpecificTime').focus(); }
    else { chosenSlot = null; updateSummary(); }
  });
  $('mpSpecificTime')?.addEventListener('input', syncSpecificSlot);
  $('mpShowTimes')?.addEventListener('click', () => { if (!fallback) loadDayTimes(); });
  serviceOptions();
  syncPaymentFields();
  renderCalendar();
  loadMonthAvailability();
  resetTimes();
}

let adminState = { tab: 'overview', teamQ: '', teamRole: '', teamStatus: '', teamPage: 1, editingStaffId: null, staffFormOpen: false, marketingFormOpen: false, settingsFormOpen: false, emailFormOpen: false, expandedClientId: null, clientDetail: null, clientEditOpen: false,
  agendaQ: '', agendaStatus: '', agendaDate: '', agendaRange: 'today', agendaFrom: '', agendaTo: '', agendaPsychologist: '', agendaPage: 1, agendaClientId: '', agendaClientName: '', clientQ: '', clientOrigin: '', clientStatus: '', clientPage: 1,
  auditQ: '', auditPage: 1, marketingQ: '', marketingStatus: '', marketingPage: 1,
  financeQ: '', financeStatus: '', paymentsPage: 1, plansPage: 1, entriesPage: 1, refundsPage: 1,
  financeTab: 'summary', financeEntryOpen: false, entriesQ: '', entriesType: 'expense', entriesStatus: '',
  plansQ: '', plansStatus: '', refundsQ: '', financePeriod: 90, financeItemQ: '',
  emailQ: '', emailStatus: '', emailPage: 1, funnelPeriod: 'last7' };
const badge = (text, kind = '') => `<span class="badge ${esc(String(kind).replace(/[^a-z0-9_-]/gi, ''))}">${esc(text)}</span>`;
const emptyState = (title, text) => `<div class="empty-state"><strong>${esc(title)}</strong><p class="muted">${esc(text)}</p></div>`;
const kpiCard = (label, value, hint = '', tab = '') => tab
  ? `<button type="button" class="card kpi" onclick="adminTab('${tab}')"><span class="muted">${esc(label)}</span><strong>${esc(value)}</strong>${hint ? `<small>${esc(hint)}</small>` : ''}</button>`
  : `<div class="card kpi"><span class="muted">${esc(label)}</span><strong>${esc(value)}</strong>${hint ? `<small>${esc(hint)}</small>` : ''}</div>`;
function responsiveTable(headers, rows, emptyTitle = 'Nada por aqui ainda', emptyText = 'Quando houver registros, eles aparecem nesta lista.') {
  if (!rows.length) return emptyState(emptyTitle, emptyText);
  return `<div class="table-wrap"><table class="responsive-table"><thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
const td = (label, content) => `<td data-label="${esc(label)}">${content}</td>`;

/* ---------- Ferramentas admin: reembolsos, lembretes, backup, testes ----------
   Programação defensiva: aceita formatos variados de resposta e mostra
   erro claro (sem travar a tela) se um endpoint ainda não estiver ativo. */
const TOOL_COUNT_LABELS = {
  users: 'Usuários', clients: 'Clientes', staff: 'Equipe', appointments: 'Consultas',
  payments: 'Pagamentos', testPayments: 'Pagamentos de teste', test_payments: 'Pagamentos de teste',
  userPlans: 'Planos de clientes', user_plans: 'Planos de clientes', plans: 'Planos',
  creditLedger: 'Créditos', credit_ledger: 'Créditos', emails: 'E-mails', emailQueue: 'Fila de e-mails',
  email_queue: 'Fila de e-mails', auditLog: 'Auditoria', audit_log: 'Auditoria', invites: 'Convites',
  financeEntries: 'Lançamentos financeiros', finance_entries: 'Lançamentos financeiros',
  marketing: 'Marketing', notes: 'Anotações', reminders: 'Lembretes',
  checked: 'Verificados', due: 'Devidos', sent: 'Enviados', created: 'Criados', queued: 'Na fila',
  processed: 'Processados', skipped: 'Ignorados', failed: 'Falhas', errors: 'Erros',
  deleted: 'Apagados', removed: 'Removidos', total: 'Total',
};
function toolCountsOf(out) {
  if (!out || typeof out !== 'object') return null;
  for (const key of ['counts', 'deleted', 'removed', 'summary', 'preview', 'result']) {
    const v = out[key];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const entries = Object.entries(v).filter(([, n]) => typeof n === 'number' && Number.isFinite(n));
      if (entries.length) return entries;
    }
  }
  const known = Object.keys(TOOL_COUNT_LABELS);
  const entries = Object.entries(out).filter(([k, n]) => known.includes(k) && typeof n === 'number' && Number.isFinite(n));
  return entries.length ? entries : null;
}
function toolResultHtml(out, fallback = 'Concluído.') {
  if (!out || typeof out !== 'object') return `<p>${esc(fallback)}</p>`;
  const parts = [];
  if (out.message) parts.push(`<p>${esc(out.message)}</p>`);
  const counts = toolCountsOf(out);
  if (counts) {
    parts.push(`<ul class="tool-counts">${counts.map(([k, n]) => `<li><span>${esc(TOOL_COUNT_LABELS[k] || k)}</span><strong>${esc(n)}</strong></li>`).join('')}</ul>`);
  }
  const items = Array.isArray(out.items) ? out.items : (Array.isArray(out.records) ? out.records : null);
  if (items) {
    parts.push(`<p><strong>${items.length}</strong> registro(s) identificado(s).</p>`);
    if (items.length) {
      parts.push(`<ul class="tool-items">${items.slice(0, 10).map(item => {
        const label = typeof item === 'string' ? item
          : [item.type, item.label || item.name || item.email || item.description || item.id].filter(Boolean).join(' · ');
        return `<li>${esc(label || 'registro')}</li>`;
      }).join('')}</ul>${items.length > 10 ? `<p class="muted small">…e mais ${items.length - 10} registro(s).</p>` : ''}`);
    }
  }
  if (!parts.length) parts.push(`<p>${esc(fallback)}</p>`);
  return parts.join('');
}
function toolTotalOf(out) {
  if (!out || typeof out !== 'object') return null;
  if (typeof out.total === 'number') return out.total;
  const counts = toolCountsOf(out);
  if (counts) {
    const withoutTotal = counts.filter(([k]) => k !== 'total');
    if (withoutTotal.length) return withoutTotal.reduce((s, [, n]) => s + n, 0);
    const totalEntry = counts.find(([k]) => k === 'total');
    if (totalEntry) return totalEntry[1];
  }
  if (Array.isArray(out.items)) return out.items.length;
  if (Array.isArray(out.records)) return out.records.length;
  return null;
}
function pendingRefundsOf(data) {
  const raw = data.refundsPending || data.pendingRefunds || data.refunds || data.appointments || [];
  return (Array.isArray(raw) ? raw : [])
    .map(a => ({
      id: a.id || a.appointmentId,
      clientName: a.clientName || a.client?.name || a.name || 'Cliente',
      service: a.service || '',
      slot: a.slot || a.appointmentSlot || '',
      cancelledAt: a.cancelledAt || '',
      amount: Number(a.refundRemainingAmount ?? a.refundAmount ?? a.amount ?? a.refund ?? 0),
      policy: a.cancelPolicy || a.policy || '',
      refundedAt: a.refundedAt || null,
      status: a.status || '',
    }))
    .filter(r => r.id && r.amount > 0 && !r.refundedAt
      && !['refunded', 'refund_completed', 'completed_refund'].includes(r.status)
      && (!data.appointments || raw !== data.appointments || r.status === 'cancelled'))
    .sort((a, b) => String(a.cancelledAt || a.slot).localeCompare(String(b.cancelledAt || b.slot)));
}
function refreshTestCleanupButton() {
  const input = document.getElementById('testCleanupConfirm');
  const btn = document.getElementById('testCleanupExecute');
  const box = document.getElementById('testCleanupResult');
  if (!input || !btn || !box) return;
  const previewLoaded = box.dataset.previewLoaded === '1';
  const total = box.dataset.previewTotal === '' || box.dataset.previewTotal == null ? null : Number(box.dataset.previewTotal);
  btn.disabled = !previewLoaded || input.value.trim() !== 'LIMPAR TESTES' || total === 0;
}
document.addEventListener('input', (e) => {
  if (e.target && e.target.id === 'testCleanupConfirm') refreshTestCleanupButton();
  if (e.target && e.target.id === 'allClientsConfirm') refreshAllClientsButton();
});
function refreshAllClientsButton() {
  const input = document.getElementById('allClientsConfirm');
  const btn = document.getElementById('allClientsExecute');
  const box = document.getElementById('allClientsResult');
  if (!input || !btn || !box) return;
  btn.disabled = !(box.dataset.backupDownloaded === '1'
    && box.dataset.previewLoaded === '1'
    && Number(box.dataset.previewClients || 0) > 0
    && input.value.trim() === 'APAGAR CLIENTES');
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-admin-action]');
  if (!btn || btn.disabled) return;
  const action = btn.dataset.adminAction;
  const originalText = btn.textContent;
  const setBusy = (busy, text) => { btn.disabled = busy; btn.textContent = busy ? text : originalText; };

  if (action === 'refund') {
    openRefundModal(btn);
    return;
  }

  if (action === 'reminders-run') {
    const resultEl = document.getElementById('remindersResult');
    setBusy(true, 'Executando…');
    try {
      const out = await api('/api/admin/reminders/run', { method: 'POST', body: JSON.stringify({}) });
      if (resultEl) resultEl.innerHTML = toolResultHtml(out, 'Verificação de lembretes executada.');
      toast(out.message || 'Lembretes executados.');
      setBusy(false);
    } catch (err) {
      setBusy(false);
      const msg = `Não foi possível executar os lembretes agora: ${err.message} Nenhum lembrete foi confirmado nesta tentativa; tente novamente em instantes.`;
      if (resultEl) resultEl.innerHTML = `<p class="error" role="alert">${esc(msg)}</p>`;
      toast(msg);
    }
    return;
  }

  if (action === 'test-preview') {
    const resultEl = document.getElementById('testCleanupResult');
    setBusy(true, 'Consultando…');
    try {
      const out = await api('/api/admin/test-data/preview');
      const total = toolTotalOf(out);
      if (resultEl) {
        resultEl.dataset.previewLoaded = '1';
        document.getElementById('testCleanupConfirmWrap')?.removeAttribute('hidden');
        resultEl.dataset.previewTotal = total == null ? '' : String(total);
        resultEl.innerHTML = `<p><strong>Prévia da limpeza</strong> — nada foi apagado ainda.</p>`
          + toolResultHtml(out, 'Prévia carregada.')
          + (total === 0
            ? '<p class="ok">Nada de teste para limpar no momento.</p>'
            : '<p class="muted small">Confira a prévia. Para apagar somente esses dados de teste, digite LIMPAR TESTES abaixo e execute.</p>');
      }
      setBusy(false);
      refreshTestCleanupButton();
    } catch (err) {
      setBusy(false);
      if (resultEl) {
        resultEl.dataset.previewLoaded = '';
        resultEl.dataset.previewTotal = '';
        resultEl.innerHTML = `<p class="error" role="alert">Não foi possível ver a prévia agora: ${esc(err.message)} Nada foi apagado.</p>`;
      }
      refreshTestCleanupButton();
    }
    return;
  }

  if (action === 'test-cleanup') {
    const input = document.getElementById('testCleanupConfirm');
    const resultEl = document.getElementById('testCleanupResult');
    if (!input || input.value.trim() !== 'LIMPAR TESTES') {
      toast('Digite LIMPAR TESTES para confirmar a limpeza.');
      if (input) input.focus();
      return;
    }
    if (!await confirmModal('Apagar definitivamente os dados de teste mostrados na prévia?\n\nDados reais de clientes não devem ser apagados por esta ação. Ela não pode ser desfeita.')) return;
    setBusy(true, 'Limpando…');
    try {
      const out = await api('/api/admin/test-data/cleanup', {
        method: 'POST', body: JSON.stringify({ confirm: true, confirmText: 'APAGAR DADOS DE TESTE', confirmation: 'LIMPAR TESTES' }),
      });
      if (resultEl) {
        resultEl.dataset.previewLoaded = '';
        resultEl.dataset.previewTotal = '';
        resultEl.innerHTML = `<p><strong>Limpeza concluída.</strong></p>` + toolResultHtml(out, 'Dados de teste apagados.')
          + '<p class="muted small">Atualize o painel para ver os números já sem os dados de teste.</p>';
      }
      if (input) input.value = '';
      toast(out.message || 'Dados de teste apagados.');
      btn.textContent = originalText;
      refreshTestCleanupButton();
    } catch (err) {
      setBusy(false);
      if (resultEl) resultEl.innerHTML = `<p class="error" role="alert">Não foi possível limpar agora: ${esc(err.message)} Confira a prévia de novo antes de repetir.</p>`;
      toast(`Não foi possível limpar os dados de teste: ${err.message}`);
      refreshTestCleanupButton();
    }
  }

  if (action === 'backup-json' || action === 'backup-csv') {
    const password = await promptModal({ title: 'Baixar backup', label: 'Confirme sua senha atual. O arquivo é confidencial.', required: true, inputType: 'password', confirmLabel: 'Baixar' });
    if (!password) return;
    setBusy(true, 'Baixando…');
    try {
      const isJson = action === 'backup-json';
      const response = await fetch(isJson ? '/api/admin/backup.json' : '/api/admin/backup.csv', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: password }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || 'Não foi possível baixar o backup agora.');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `psi-social-backup-${new Date().toISOString().slice(0, 10)}.${isJson ? 'json' : 'csv'}`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('Backup baixado. Guarde em local seguro.');
    } catch (err) { toast(err.message); }
    setBusy(false);
    return;
  }

  if (action === 'all-clients-backup') {
    const resultEl = document.getElementById('allClientsResult');
    const password = await promptModal({ title: 'Baixar backup antes de apagar', label: 'Confirme sua senha atual. O arquivo é confidencial.', required: true, inputType: 'password', confirmLabel: 'Baixar backup' });
    if (!password) return;
    setBusy(true, 'Baixando…');
    try {
      const response = await fetch('/api/admin/backup.json', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: password }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || 'Não foi possível baixar o backup agora.');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `psi-social-backup-antes-apagar-clientes-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      if (resultEl) {
        resultEl.dataset.backupDownloaded = '1';
        resultEl.innerHTML = '<p class="ok">Backup JSON baixado. Agora veja a prévia (passo 2).</p>';
      }
      toast('Backup JSON baixado.');
    } catch (err) {
      if (resultEl) resultEl.innerHTML = `<p class="error" role="alert">${esc(err.message)} Nada foi apagado.</p>`;
      toast(err.message);
    }
    setBusy(false);
    refreshAllClientsButton();
    return;
  }

  if (action === 'all-clients-preview') {
    const resultEl = document.getElementById('allClientsResult');
    setBusy(true, 'Consultando…');
    try {
      const out = await api('/api/admin/clients-cleanup/preview');
      const c = out.counts || {};
      if (resultEl) {
        resultEl.dataset.previewLoaded = '1';
        resultEl.dataset.previewClients = String(c.clients || 0);
        document.getElementById('allClientsConfirmWrap')?.removeAttribute('hidden');
        resultEl.innerHTML = `<p><strong>Prévia — nada foi apagado ainda.</strong></p>
          <ul class="muted small">
            <li>Clientes: <strong>${c.clients || 0}</strong> · Consultas: ${c.appointments || 0} · Pagamentos: ${c.payments || 0}</li>
            <li>Planos: ${c.userPlans || 0} · Créditos: ${c.creditLedger || 0} · Notificações: ${c.notifications || 0}</li>
            <li>Arquivos: ${c.patientFiles || 0} · Lançamentos vinculados: ${c.financeEntries || 0} · E-mails na fila: ${c.emailQueue || 0}</li>
            <li>Preservados: equipe/admin (${out.preserved?.staffAndAdmin || 0}), configurações, marketing e despesas não vinculadas.</li>
          </ul>`
          + (resultEl.dataset.backupDownloaded === '1'
            ? '<p class="muted small">Confira os números, digite APAGAR CLIENTES e execute.</p>'
            : '<p class="error">Baixe o backup JSON (passo 1) antes de executar.</p>');
      }
    } catch (err) {
      if (resultEl) resultEl.innerHTML = `<p class="error" role="alert">Não foi possível ver a prévia: ${esc(err.message)} Nada foi apagado.</p>`;
    }
    setBusy(false);
    refreshAllClientsButton();
    return;
  }

  if (action === 'all-clients-cleanup') {
    const input = document.getElementById('allClientsConfirm');
    const resultEl = document.getElementById('allClientsResult');
    if (!input || input.value.trim() !== 'APAGAR CLIENTES') {
      toast('Digite APAGAR CLIENTES para confirmar.');
      if (input) input.focus();
      return;
    }
    if (!await confirmModal('Apagar definitivamente TODOS os clientes atuais e os vínculos mostrados na prévia?\n\nEquipe, configurações, marketing e despesas não vinculadas ficam. Não pode ser desfeito.')) return;
    setBusy(true, 'Apagando…');
    try {
      const out = await api('/api/admin/clients-cleanup', {
        method: 'POST',
        body: JSON.stringify({ confirm: true, confirmText: 'APAGAR CLIENTES', backupDownloaded: resultEl?.dataset.backupDownloaded === '1' }),
      });
      if (resultEl) {
        resultEl.dataset.previewLoaded = '';
        resultEl.dataset.previewClients = '0';
        resultEl.innerHTML = `<p class="ok"><strong>${esc(out.message || 'Clientes apagados.')}</strong></p><p class="muted small">Atualize o painel para ver Clientes, Agenda e Financeiro já limpos.</p>`;
      }
      if (input) input.value = '';
      toast(out.message || 'Clientes apagados.');
      btn.textContent = originalText;
    } catch (err) {
      setBusy(false);
      if (resultEl) resultEl.innerHTML = `<p class="error" role="alert">Não foi possível apagar agora: ${esc(err.message)} Confira a prévia de novo antes de repetir.</p>`;
      toast(`Não foi possível apagar os clientes: ${err.message}`);
    }
    refreshAllClientsButton();
    return;
  }
});


let waState = { selected: null, query: '', filter: 'all' };
const waInitials = (c) => {
  const name = String(c.contactName || '').trim();
  if (name) return name.split(/\s+/).slice(0, 2).map(p => p[0]).join('').toLocaleUpperCase('pt-BR');
  const d = String(c.waId || '').replace(/\D/g, '');
  return d.slice(-2) || 'WA';
};
const waWindowInfo = (c) => {
  const last = c.lastInboundAt ? Date.parse(c.lastInboundAt) : 0;
  if (!last) return { open: false, label: 'Janela de 24h fechada', detail: 'A pessoa ainda não chamou a clínica.' };
  const left = 24 * 3600e3 - (Date.now() - last);
  if (left <= 0) return { open: false, label: 'Janela de 24h fechada', detail: 'Para retomar, a pessoa precisa chamar ou é preciso um modelo aprovado.' };
  const h = Math.floor(left / 3600e3), m = Math.max(1, Math.round((left % 3600e3) / 60e3));
  return { open: true, label: 'Janela de 24h aberta', detail: `Dá para responder livremente por mais ${h ? `${h}h` : ''}${h && m ? ' ' : ''}${m}min.` };
};
const waStatusChips = (c, win) => [
  c.needsHuman ? '<span class="wa-chip warn">Precisa de pessoa</span>' : '',
  win.open ? '' : `<span class="wa-chip muted-chip">${win.label}</span>`,
  c.optOut ? '<span class="wa-chip danger">Não quer divulgação</span>' : '',
].join('');
const waTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return dayKey(iso) === dayKey(new Date().toISOString()) ? fmtTime(iso) : d.toLocaleDateString('pt-BR', { timeZone: CLINIC_TIME_ZONE, day: '2-digit', month: '2-digit' });
};
async function adminWhatsapp() {
  const data = await api('/api/admin/whatsapp/conversations');
  const all = data.conversations || [];
  const q = waState.query.trim().toLocaleLowerCase('pt-BR');
  const convs = all.filter(c => {
    if (waState.filter === 'unread' && !c.unread) return false;
    if (waState.filter === 'human' && !c.needsHuman) return false;
    if (!q) return true;
    return [c.contactName, c.waId, c.lastMessagePreview].join(' ').toLocaleLowerCase('pt-BR').includes(q);
  });
  const unreadTotal = all.reduce((n, c) => n + (Number(c.unread) || 0), 0);
  const humanTotal = all.filter(c => c.needsHuman).length;
  let detail = `<section class="wa-detail wa-detail-empty" aria-label="Conversa selecionada">
    <div class="wa-empty-mark" aria-hidden="true">${WHATSAPP_ICON}</div>
    <h2>Escolha uma conversa</h2>
    <p>As mensagens da clínica aparecem aqui, com o histórico e a resposta da equipe no mesmo lugar.</p></section>`;
  if (waState.selected) {
    try {
      const d = await api(`/api/admin/whatsapp/conversations/${waState.selected}`);
      const c = d.conversation;
      const win = waWindowInfo(c);
      const messages = d.messages || [];
      detail = `<section class="wa-detail" aria-label="Conversa com ${esc(c.contactName || ('+' + c.waId))}">
        <header class="wa-detail-head">
          <button class="wa-back" type="button" onclick="waBack()" aria-label="Voltar para a lista de conversas">‹</button>
          <span class="wa-avatar" aria-hidden="true">${esc(waInitials(c))}</span>
          <div class="wa-detail-title"><h2>${esc(c.contactName || ('+' + c.waId))}</h2><p>+${esc(c.waId)}</p></div>
          <button class="wa-icon-btn" type="button" onclick="adminTab('whatsapp')" aria-label="Atualizar conversa" title="Atualizar">↻</button>
        </header>
        ${(c.needsHuman || c.optOut || !win.open) ? `<div class="wa-statusbar"><div class="wa-chips">${waStatusChips(c, win)}</div>${win.open ? '' : `<p>${esc(win.detail)}</p>`}</div>` : ''}
        <div class="wa-messages" id="waMessages" aria-live="polite">${messages.map(m => `<article class="wa-msg ${m.direction === 'out' ? 'out' : 'in'} ${m.status === 'error' ? 'is-error' : ''}">
          <p>${esc(m.text)}</p>
          <small>${esc(waTime(m.createdAt))} · ${m.direction === 'out' ? (m.source === 'auto' ? 'resposta automática' : m.source === 'app' ? 'enviada pelo app' : m.source === 'history' ? 'histórico' : 'equipe') : 'recebida'}${m.status ? ` · ${esc({ received: 'recebida', sent: 'enviada', delivered: 'entregue', read: 'lida', played: 'ouvida', pending: 'pendente', error: 'não enviada', not_configured: 'API não conectada' }[m.status] || m.status)}` : ''}</small>
          ${m.error ? `<small class="wa-msg-error">${esc(m.error)}</small>` : ''}</article>`).join('') || '<div class="wa-empty-inline"><strong>Ainda sem mensagens</strong><p>Quando houver contato, o histórico fica guardado aqui.</p></div>'}</div>
        <button type="button" id="waNewPill" class="wa-new-pill" hidden onclick="waScrollBottom()">↓ Mensagens novas</button>
        <form id="waReplyForm" class="wa-composer">
          <label class="wa-sr-only" for="waReplyText">Responder como equipe da PSI Social</label>
          <div class="wa-composer-row">
            <textarea id="waReplyText" name="text" rows="2" maxlength="4096" required ${win.open && data.configured ? '' : 'disabled'} placeholder="${win.open ? 'Mensagem…' : 'Janela fechada — aguarde a pessoa chamar.'}"></textarea>
            <button class="btn primary wa-send" type="submit" ${win.open && data.configured ? '' : 'disabled'}>Enviar</button>
          </div>
          <div class="wa-composer-actions">
            <span class="wa-auto-state"><i aria-hidden="true"></i>Automática ${c.autoReply === false ? 'desligada' : 'ligada'}</span>
            <button class="link-btn" type="button" onclick="waToggleAuto('${c.id}', ${c.autoReply === false})">${c.autoReply === false ? 'Ligar' : 'Desligar'}</button>
          </div>
        </form></section>`;
    } catch (e) {
      detail = `<section class="wa-detail wa-detail-empty"><h2>Conversa indisponível</h2><p>${esc(e.message)}</p><button class="btn" type="button" onclick="waBack()">Voltar para a lista</button></section>`;
    }
  }
  const syncError = data.sync?.results?.find(r => !r.ok && r.error)?.error || '';
  const syncUnavailable = /only available to WhatsApp Business App|131000\/10/i.test(syncError);
  const filterBtn = (value, label, count) => `<button type="button" class="wa-filter ${waState.filter === value ? 'active' : ''}" onclick="waSetFilter('${value}')" aria-pressed="${waState.filter === value}">${label}${count ? ` <span>${count}</span>` : ''}</button>`;
  return `<div class="wa-shell ${waState.selected ? 'has-selected' : ''}">
    ${data.configured ? '' : '<div class="wa-notice" role="status"><strong>API ainda não conectada.</strong><span>A tela está pronta; nada é enviado até as credenciais da Meta estarem ativas.</span></div>'}
    <div class="wa-layout">
      <section class="wa-list-card" aria-label="Lista de conversas">
        <header class="wa-list-head"><div class="wa-list-title"><h2>Conversas</h2>${all.length ? `<span>${all.length}</span>` : ''}</div>
          <div class="wa-list-actions">${syncUnavailable ? '' : '<button class="wa-icon-btn" type="button" onclick="waSyncHistory()" aria-label="Sincronizar histórico" title="Sincronizar histórico">⇅</button>'}
          <button class="wa-icon-btn" type="button" onclick="adminTab('whatsapp')" aria-label="Atualizar conversas" title="Atualizar">↻</button></div></header>
        ${syncUnavailable ? '<details class="wa-history-note"><summary>Histórico antigo indisponível neste número</summary><p>A Meta não libera importar conversas antigas para esta conexão. Mensagens novas aparecem aqui normalmente.</p></details>' : (syncError ? `<details class="wa-history-note is-error"><summary>Não foi possível sincronizar agora</summary><p>${esc(syncError)}</p></details>` : '')}
        ${data.sync?.history?.errors?.some(e => String(e.code) === '2593109') ? '<details class="wa-history-note"><summary>Histórico antigo não compartilhado</summary><p>Na conexão, o compartilhamento ficou desligado; mensagens novas continuam aparecendo.</p></details>' : ''}
        <label class="wa-search"><span>Buscar conversa</span><input id="waSearch" type="search" value="${esc(waState.query)}" placeholder="Nome, telefone ou mensagem" autocomplete="off" oninput="waSearch(this.value)"></label>
        <div class="wa-filters" aria-label="Filtrar conversas">${filterBtn('all', 'Todas', all.length)}${filterBtn('unread', 'Não lidas', unreadTotal)}${filterBtn('human', 'Precisa de pessoa', humanTotal)}</div>
        <div class="wa-list">${convs.map(c => `<button type="button" class="wa-conv ${waState.selected === c.id ? 'active' : ''} ${c.unread ? 'unread' : ''}" onclick="waOpen('${c.id}')" aria-current="${waState.selected === c.id}">
          <span class="wa-avatar" aria-hidden="true">${esc(waInitials(c))}</span>
          <span class="wa-conv-main"><span class="wa-conv-top"><strong>${esc(c.contactName || ('+' + c.waId))}</strong><time>${esc(waTime(c.lastMessageAt || c.updatedAt))}</time></span>
          <span class="wa-conv-preview">${esc(c.lastMessagePreview || 'Sem mensagem ainda')}</span>
          <span class="wa-conv-tags">${c.needsHuman ? '<em>Precisa de pessoa</em>' : ''}${c.optOut ? '<em>Não quer divulgação</em>' : ''}</span></span>
          ${c.unread ? `<span class="wa-unread" aria-label="${c.unread} mensagens não lidas">${c.unread > 99 ? '99+' : c.unread}</span>` : ''}
        </button>`).join('') || `<div class="wa-empty-inline"><strong>${all.length ? 'Nada encontrado' : 'Nenhuma conversa ainda'}</strong><p>${all.length ? 'Tente outro nome ou limpe o filtro.' : 'Quando alguém chamar a clínica no WhatsApp, a conversa aparece aqui.'}</p>${all.length ? '<button class="btn" type="button" onclick="waClearFilters()">Limpar busca e filtro</button>' : ''}</div>`}</div>
      </section>${detail}
    </div></div>`;
}
window.waSyncHistory = async () => {
  try { const r = await api('/api/admin/whatsapp/sync', { method:'POST', body:'{}' }); const errs=(r.results||[]).filter(x=>!x.ok).map(x=>x.error).filter(Boolean); toast(r.ok ? 'Sincronização pedida à Meta. As conversas vão aparecer aos poucos.' : (/only available to WhatsApp Business App|131000\/10/i.test(errs[0]||'') ? 'Histórico antigo indisponível neste número. Mensagens novas aparecem aqui normalmente.' : ('Não foi possível sincronizar: '+(errs[0]||'erro sem detalhe')))); }
  catch (err) { toast(err.message); }
  adminDashboard('whatsapp');
};
window.waOpen = (id) => { waState.selected = id; adminDashboard('whatsapp'); };
window.waBack = () => { waState.selected = null; adminDashboard('whatsapp'); };
window.waSetFilter = (value) => { waState.filter = value; adminDashboard('whatsapp'); };
window.waClearFilters = () => { waState.query = ''; waState.filter = 'all'; adminDashboard('whatsapp'); };
let waSearchTimer = null;
window.waSearch = (value) => {
  waState.query = value;
  clearTimeout(waSearchTimer);
  waSearchTimer = setTimeout(async () => {
    await adminDashboard('whatsapp');
    const input = document.getElementById('waSearch');
    if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }, 350);
};
window.waToggleAuto = async (id, value) => {
  try { await api(`/api/admin/whatsapp/conversations/${id}`, { method: 'PATCH', body: JSON.stringify({ autoReply: value }) }); toast(value ? 'Resposta automática ligada.' : 'Resposta automática desligada.'); }
  catch (err) { toast(err.message); }
  adminDashboard('whatsapp');
};

/* Atualização automática do WhatsApp (v154): polling leve de 7s enquanto a
   tela estiver aberta e visível. Só redesenha se algo mudou, preservando
   rascunho, busca e posição de leitura. */
let waAutoTimer = null, waAutoRunning = false, waSig = null, waPreserve = null;
window.waScrollBottom = () => { const b = document.getElementById('waMessages'); if (b) b.scrollTop = b.scrollHeight; const pill = document.getElementById('waNewPill'); if (pill) pill.hidden = true; };
async function waSignature() {
  const data = await api('/api/admin/whatsapp/conversations');
  let sig = (data.conversations || []).map(c => [c.id, c.lastMessageAt || c.updatedAt || '', c.unread || 0, c.needsHuman ? 1 : 0].join(':')).join('|');
  if (waState.selected) {
    const d = await api(`/api/admin/whatsapp/conversations/${waState.selected}`);
    const msgs = d.messages || [];
    sig += '#' + msgs.length + ':' + (msgs.length ? [msgs[msgs.length - 1].id, msgs[msgs.length - 1].status || ''].join(':') : '');
  }
  return sig;
}
function waStopAuto() { if (waAutoTimer) { clearInterval(waAutoTimer); waAutoTimer = null; } }
function waStartAuto() {
  waStopAuto();
  waAutoTimer = setInterval(async () => {
    if (document.hidden || waAutoRunning) return;
    if (!document.querySelector('.wa-shell')) { waStopAuto(); return; }
    waAutoRunning = true;
    try {
      const sig = await waSignature();
      if (waSig === null) { waSig = sig; return; }
      if (sig === waSig) return;
      waSig = sig;
      const box = document.getElementById('waMessages');
      const draft = document.getElementById('waReplyText');
      const search = document.getElementById('waSearch');
      waPreserve = {
        draft: draft ? draft.value : '',
        draftFocus: document.activeElement === draft,
        searchFocus: document.activeElement === search,
        scrollTop: box ? box.scrollTop : 0,
        atBottom: box ? (box.scrollHeight - box.scrollTop - box.clientHeight < 80) : true,
        pageY: window.scrollY,
      };
      await adminDashboard('whatsapp');
    } catch (e) { /* rede instável: tenta no próximo ciclo */ }
    finally { waAutoRunning = false; }
  }, 7000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && document.querySelector('.wa-shell')) waSig = null; });

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'waReplyForm') return;
  e.preventDefault();
  const button = e.target.querySelector('[type="submit"]');
  const text = new FormData(e.target).get('text');
  if (button) { button.disabled = true; button.textContent = 'Enviando…'; }
  try { await api(`/api/admin/whatsapp/conversations/${waState.selected}/reply`, { method: 'POST', body: JSON.stringify({ text }) }); toast('Mensagem enviada.'); }
  catch (err) { toast(err.message); }
  adminDashboard('whatsapp');
});

const ADMIN_TABS_META = {
  overview: { label: 'Visão geral', icon: '⌂', group: 'Empresa', desc: 'O coração da empresa: hoje, dinheiro, clientes entrando e o que precisa de você.' },
  appointments: { label: 'Agenda', icon: '▦', group: 'Empresa', desc: 'Consultas de hoje e dos próximos dias. Toque numa consulta para ver os detalhes.' },
  psychAgenda: { label: 'Minha agenda', icon: '◐', group: 'Psicóloga/o', desc: 'Somente suas consultas atribuídas, link, presença e anotações clínicas próprias.' },
  clients: { label: 'Pacientes', icon: '☰', group: 'Empresa', desc: 'Todo mundo numa lista só: quem veio pelo site e quem foi cadastrado à mão.' },
  companies: { label: 'Empresas parceiras', icon: '▤', group: 'Empresa', desc: 'Convênios, funcionários, relatórios de uso e faturas.' },
  finance: { label: 'Financeiro', icon: '◈', group: 'Empresa', desc: 'Quanto entrou, quanto falta receber e o que vence.' },
  team: { label: 'Equipe', icon: '◎', group: 'Gestão', desc: 'Quem trabalha na clínica e o que cada pessoa pode ver.' },
  marketing: { label: 'Conteúdo / Instagram', icon: '✦', group: 'Captação', desc: 'Ideias de posts com a conferência das regras do CRP/CFP.' },
  settings: { label: 'Configurações', icon: '⚙', group: 'Sistema', desc: 'Dados da clínica, e-mails automáticos, campanha para empresas e backup.' },
  whatsapp: { label: 'WhatsApp', icon: '✆', group: 'Captação', desc: 'Conversas da clínica. Responda você mesmo ou deixe a resposta automática.' },
  notifications: { label: 'Avisos', icon: '◔', group: 'Dia a dia', desc: 'Novos agendamentos, reagendamentos e mensagens numa lista só.' },
  audit: { label: 'Registro do sistema', icon: '☷', group: 'Sistema', desc: 'Quem fez o quê no painel. Sem conteúdo clínico e sem senhas.' },
};
function adminOverviewQuery(tab) {
  // Só a lista da tela atual, paginada/buscável no servidor (escala 500+).
  const params = new URLSearchParams({ view: tab });
  const set = (k, v) => { if (v !== '' && v != null) params.set(k, String(v)); };
  if (tab === 'appointments') {
    set('appointmentsPage', adminState.agendaPage); set('appointmentsLimit', 20);
    set('appointmentsQ', adminState.agendaQ); set('appointmentsStatus', adminState.agendaStatus);
    set('appointmentsRange', adminState.agendaRange || 'today');
    if (adminState.agendaRange === 'custom') { set('appointmentsFrom', adminState.agendaFrom); set('appointmentsTo', adminState.agendaTo); }
    set('appointmentsPsychologistId', adminState.agendaPsychologist);
    set('appointmentsClientId', adminState.agendaClientId);
  } else if (tab === 'clients') {
    set('clientsPage', adminState.clientPage); set('clientsLimit', 25); set('clientsQ', adminState.clientQ);
    set('clientsOrigin', adminState.clientOrigin); set('clientsStatus', adminState.clientStatus);
  } else if (tab === 'finance') {
    set('paymentsPage', adminState.paymentsPage); set('paymentsLimit', 25);
    set('paymentsQ', adminState.financeQ); set('paymentsStatus', adminState.financeTab === 'receivable' ? 'pending' : adminState.financeStatus);
    set('userPlansPage', adminState.plansPage); set('userPlansLimit', 25); set('userPlansQ', adminState.plansQ); set('userPlansStatus', adminState.plansStatus);
    set('financeEntriesPage', adminState.entriesPage); set('financeEntriesLimit', 25); set('financeEntriesQ', adminState.entriesQ); set('financeEntriesType', adminState.entriesType); set('financeEntriesStatus', adminState.entriesStatus);
    set('refundsPage', adminState.refundsPage); set('refundsLimit', 25); set('refundsQ', adminState.refundsQ); set('financePeriod', adminState.financePeriod);
  } else if (tab === 'audit') {
    set('auditPage', adminState.auditPage); set('auditLimit', 50); set('auditQ', adminState.auditQ);
  }
  return params;
}
let adminRenderSeq = 0;
async function adminDashboard(tab = adminState.tab || 'overview') {
  const seq = ++adminRenderSeq;
  adminState.tab = tab;
  const isAdmin = hasRoleUi('administrador_geral');
  const canReception = hasAnyRoleUi(['administrador_geral', 'recepcao']);
  const canAdminFinance = hasAnyRoleUi(['administrador_geral', 'administrativo']);
  const tabs = [['overview', 'Visão geral']];
  if (canReception) tabs.push(['appointments', 'Agenda'], ['clients', 'Pacientes']);
  if (hasRoleUi('psicologo')) tabs.push(['psychAgenda', 'Minha agenda']);
  if (canAdminFinance) tabs.push(['finance', 'Financeiro'], ['companies', 'Empresas parceiras']);
  if (canReception) tabs.push(['whatsapp', 'WhatsApp']);
  if (isAdmin) tabs.push(['marketing', 'Conteúdo / Instagram']);
  if (hasAnyRoleUi(['administrador_geral', 'rh'])) tabs.push(['team', 'Equipe']);
  if (isAdmin) tabs.push(['settings', 'Configurações'], ['audit', 'Registro do sistema']);
  if (tab === 'psychAgenda' && hasRoleUi('psicologo')) return psychologistDashboard('agenda');
  if (tab !== 'notifications' && !tabs.some(([v]) => v === tab)) tab = adminState.tab = 'overview';
  let data;
  try { data = await api(`/api/admin/overview?${adminOverviewQuery(tab)}`); }
  catch (e) { app.innerHTML = `<h1>Painel</h1>${emptyState('Não foi possível carregar', e.message)}`; return; }
  if (seq !== adminRenderSeq) return;
  let body = '';
  try {
  if (tab === 'overview') body = adminOverview(data);
  else if (tab === 'appointments') body = adminAppointments(data);
  else if (tab === 'clients') body = adminClients(data);
  else if (tab === 'companies') body = await adminCompanies();
  else if (tab === 'finance') body = adminFinance(data);
  else if (tab === 'team') body = await adminTeam(data);
  else if (tab === 'marketing') body = await adminMarketing();
  else if (tab === 'settings') body = await adminSettings(data);
  else if (tab === 'audit') body = adminAudit(data);
  else if (tab === 'notifications') body = await notificationsPageHtml();
  else if (tab === 'whatsapp') body = await adminWhatsapp();
  } catch (e) { body = emptyState('Não foi possível carregar esta tela', e.message); }
  if (seq !== adminRenderSeq) return;

  const meta = ADMIN_TABS_META[tab] || {};
  const navItems = [];
  let lastGroup = '';
  for (const [v] of tabs) {
    const m = ADMIN_TABS_META[v];
    if (m.group !== lastGroup) { navItems.push({ group: m.group }); lastGroup = m.group; }
    navItems.push([v, m.label, m.icon, { active: v === tab, onclick: `adminTab('${v}')` }]);
  }
  navItems.push({ group: 'Conta' },
    ['profile', 'Minha conta', '◉', { nav: 'profile' }],
    ['logout', 'Sair', '↩', { nav: 'logout' }]);
  document.body.dataset.adminTab = tab;
  app.innerHTML = `<div class="ux-shell ux-admin admin-shell ${tab === 'whatsapp' ? 'is-whatsapp' : ''}">
    ${uxSideNav({ label: 'Áreas do painel', items: navItems,
      foot: `Quem atende: <strong>Bruna Rafaela Vieira Rocha</strong>, psicóloga · CRP 04/87168<br>Administração não vê anotações clínicas.` })}
    <div class="ux-main">
      <div class="ux-page-head ux-admin-head">
        <div><p class="eyebrow">PSI Social · ${isAdmin ? 'administrador' : 'equipe'} · ${esc(roleLabelUi())}</p>
        <h1>${esc(meta.label || 'Painel')}</h1><p class="muted">${esc(meta.desc || '')}</p></div>
        <div class="row-actions">
          ${canReception && tab === 'appointments' ? `<button class="btn primary" onclick="openReceptionSchedule()">+ Novo agendamento</button>` : ''}
          ${canReception && ['overview', 'clients'].includes(tab) ? `<button class="btn primary" onclick="adminNewPatient()">+ Cadastrar cliente</button>` : ''}
          ${tab === 'team' && hasAnyRoleUi(['administrador_geral', 'rh']) ? `<button class="btn primary" onclick="adminNewStaff()">+ Novo funcionário</button>` : ''}
          ${tab === 'marketing' ? `<button class="btn primary" onclick="toggleMarketingForm(true)">+ Nova ideia</button>` : ''}
          ${tab === 'companies' && isAdmin ? `<button class="btn primary" onclick="openCompanyForm()">+ Nova empresa</button>` : ''}
        </div>
      </div>
      <div id="adminBody">${body}</div>
    </div>
  </div>`;
  bindAdminForms(data);
  if (tab === 'clients') bindManualPatients();
  if (tab === 'whatsapp') {
    const box = document.getElementById('waMessages');
    if (waPreserve) {
      const draft = document.getElementById('waReplyText');
      if (draft && waPreserve.draft) draft.value = waPreserve.draft;
      if (box) {
        if (waPreserve.atBottom) box.scrollTop = box.scrollHeight;
        else { box.scrollTop = waPreserve.scrollTop; const pill = document.getElementById('waNewPill'); if (pill) pill.hidden = false; }
      }
      if (waPreserve.draftFocus && draft) { draft.focus(); draft.setSelectionRange(draft.value.length, draft.value.length); }
      if (waPreserve.searchFocus) { const si = document.getElementById('waSearch'); if (si) { si.focus(); si.setSelectionRange(si.value.length, si.value.length); } }
      window.scrollTo({ top: waPreserve.pageY });
      waPreserve = null;
    } else {
      if (box) box.scrollTop = box.scrollHeight;
      window.scrollTo({ top: 0 });
    }
    waStartAuto();
  } else {
    waStopAuto(); waSig = null;
    window.scrollTo({ top: 0 });
  }
}
window.adminPage = (kind, page) => {
  const map = { appointments: 'agendaPage', clients: 'clientPage', payments: 'paymentsPage',
    userPlans: 'plansPage', financeEntries: 'entriesPage', refunds: 'refundsPage',
    audit: 'auditPage', team: 'teamPage', marketing: 'marketingPage', email: 'emailPage' };
  if (map[kind]) adminState[map[kind]] = page;
  adminDashboard(adminState.tab);
};
function roleMatrixHtml(matrix) {
  if (!Array.isArray(matrix) || !matrix.length) return '';
  const roles = ['administrador_geral', 'administrativo', 'rh', 'recepcao', 'psicologo', 'cliente'];
  return `<details class="card fold"><summary><span>Matriz de perfis e permissões</span><small>Uma pessoa pode ter vários perfis; permissões se somam, clínico continua só do paciente atribuído.</small></summary>
    <div class="table-wrap"><table class="responsive-table"><thead><tr><th>Área</th>${roles.map(r => `<th>${ROLE_LABELS_UI[r]}</th>`).join('')}</tr></thead><tbody>
    ${matrix.map(row => `<tr>${td('Área', `<strong>${esc(row.area)}</strong>`)}${roles.map(r => td(ROLE_LABELS_UI[r], esc(row[r] || 'Não'))).join('')}</tr>`).join('')}
    </tbody></table></div>
    <p class="muted small">Multi-perfil: os menus se unem sem duplicar. Ex.: Recepção + Psicóloga/o alterna entre “Agenda da recepção” e “Minha agenda”; prontuário continua somente das consultas atribuídas a ela.</p></details>`;
}
const notificationState = { page: 1 };
function notificationActionsHtml(n) {
  const acts = [];
  if (['novo_agendamento', 'new_appointment'].includes(n.type) && n.relatedId && hasRoleUi('psicologo')) {
    acts.push(`<button type="button" class="btn primary" onclick="notificationAppointmentDecision('${n.id}','${n.relatedId}','accept')">Aceitar</button>`);
    acts.push(`<button type="button" class="btn danger-outline" onclick="notificationAppointmentDecision('${n.id}','${n.relatedId}','reject')">Recusar</button>`);
  }
  if (['reagendamento_solicitado', 'schedule_change_requested'].includes(n.type) && n.relatedId && hasAnyRoleUi(['administrador_geral', 'administrativo', 'recepcao'])) {
    acts.push(`<button type="button" class="btn primary" onclick="notificationScheduleDecision('${n.id}','${n.relatedId}','approve')">Autorizar</button>`);
    acts.push(`<button type="button" class="btn" onclick="notificationScheduleDecision('${n.id}','${n.relatedId}','reject')">Recusar</button>`);
  }
  if (n.tab) acts.push(`<button type="button" class="btn" onclick="openNotification('${n.id}','${esc(n.tab)}')">Abrir</button>`);
  if (!n.readAt) acts.push(`<button type="button" class="btn" onclick="markNotificationRead('${n.id}')">Marcar lida</button>`);
  return acts.length ? `<span class="row-actions">${acts.join('')}</span>` : '';
}
async function notificationsPageHtml() {
  let out;
  try { out = await api(`/api/notifications?page=${notificationState.page}&limit=20`); }
  catch (e) { return emptyState('Não foi possível carregar as notificações', e.message); }
  const items = out.items || [];
  return `<section class="ux-section" aria-label="Notificações">
    ${out.unread ? `<div class="row-actions simple-actions"><span class="muted small">${out.unread} nova(s)</span><button type="button" class="btn" onclick="markAllNotificationsRead()">Marcar todas como lidas</button></div>` : ''}
    ${items.length ? `<div class="notifications-list">${items.map(n => `<article class="notification-item card ${n.readAt ? 'is-read' : 'is-unread'}">
      <div><strong>${esc(n.title)}</strong><p>${esc(n.body || '')}</p>
      <small class="muted">${fmtDate(n.createdAt)}${n.senderName ? ' · ' + esc(n.senderName) : ''} · ${n.readAt ? 'lida' : 'não lida'}</small></div>
      ${notificationActionsHtml(n)}</article>`).join('')}</div>`
      : emptyState('Nenhuma notificação', 'Novos agendamentos, reagendamentos e mensagens do RH aparecem aqui.')}
    ${paginationHtml(out.pagination, 'notificationPage', 'notifications', 'notificações')}
  </section>`;
}
window.notificationPage = (kind, page) => {
  notificationState.page = page;
  if (isPsychologistOnlyUi()) psychologistDashboard('notifications'); else adminDashboard('notifications');
};
window.notificationAppointmentDecision = async (notificationId, appointmentId, decision) => {
  if (!await confirmModal(decision === 'accept' ? 'Aceitar confirma que você viu. O paciente já está na sua agenda/lista.' : 'Recusar? A recepção será alertada para reatribuir.')) return;
  try {
    const out = await api(`/api/psychologist/appointments/${appointmentId}/decision`, { method: 'POST', body: JSON.stringify({ decision }) });
    await api(`/api/notifications/${notificationId}/read`, { method: 'POST', body: JSON.stringify({}) }).catch(() => null);
    toast(out.message); refreshNotificationPopup(); views.dashboard();
  } catch (e) { toast(e.message); }
};
window.notificationScheduleDecision = async (notificationId, requestId, decision) => {
  const note = await promptModal({ title: decision === 'approve' ? 'Autorizar reagendamento' : 'Recusar reagendamento', label: decision === 'approve' ? 'A mudança passa a valer e fica pendente registrar contato com o paciente. Observação opcional' : 'Motivo opcional', multiline: true, confirmLabel: decision === 'approve' ? 'Autorizar' : 'Recusar' });
  if (note === null) return;
  try {
    const out = await api(`/api/schedule-change-requests/${requestId}/decision`, { method: 'POST', body: JSON.stringify({ decision, note }) });
    await api(`/api/notifications/${notificationId}/read`, { method: 'POST', body: JSON.stringify({}) }).catch(() => null);
    toast(out.message); refreshNotificationPopup(); views.dashboard();
  } catch (e) { toast(e.message); }
};
window.registerPatientContact = async (requestId, status) => {
  const note = status === 'done' ? await promptModal({ title: 'Registrar contato com o paciente', label: 'Observação opcional (canal/horário)', multiline: true, confirmLabel: 'Registrar contato feito' }) : '';
  if (note === null) return;
  try {
    const out = await api(`/api/schedule-change-requests/${requestId}/patient-contact`, { method: 'POST', body: JSON.stringify({ status, note }) });
    toast(out.message); adminDashboard('overview');
  } catch (e) { toast(e.message); }
};
function notificationsHtml(notifications) {
  const items = notifications?.items || [];
  const unread = notifications?.unread || 0;
  if (!items.length) return '';
  return `<section class="card ux-list-card notifications-card" aria-label="Notificações internas">
    <div class="section-head"><div><h2>Notificações ${unread ? badge(`${unread} nova(s)`, 'pending') : ''}</h2>
    <p class="muted small">Avisos internos do seu perfil, sem conteúdo clínico.</p></div>
    ${unread ? '<button type="button" class="btn" onclick="markAllNotificationsRead()">Marcar todas como lidas</button>' : ''}</div>
    <div class="notifications-list">${items.slice(0, 5).map(n => `<article class="notification-item ${n.readAt ? 'is-read' : 'is-unread'}">
      <div><strong>${esc(n.title)}</strong><p>${esc(n.body || '')}</p><small class="muted">${fmtDate(n.createdAt)}</small></div>
      ${notificationActionsHtml(n)}</article>`).join('')}</div>
    <div class="row-actions"><button type="button" class="btn" onclick="openAllNotifications()">Ver todas as notificações</button></div>
  </section>`;
}
function funnelHtml(data) {
  const funnel = data.funnel;
  if (!funnel || !hasAnyRoleUi(['administrador_geral','administrativo'])) return '';
  const periodKey = ['today','last7','last30'].includes(adminState.funnelPeriod) ? adminState.funnelPeriod : 'last7';
  const f = funnel[periodKey] || {};
  const pct = (v) => v == null ? '—' : `${String(v).replace('.', ',')}%`;
  const stages = [
    ['Visitas ao site', f.visits || 0, 'sessões únicas do dia'],
    ['Clicaram em agendar', f.bookingClicks || 0, `${pct(f.clickRate)} das visitas`],
    ['Geraram checkout', f.checkouts || 0, `${pct(f.checkoutRate)} dos cliques`],
    ['Pagaram / finalizaram', f.paid || 0, `${pct(f.paidRate)} dos checkouts`],
  ];
  const max = Math.max(1, ...stages.map(x => x[1]));
  return `<section class="card ux-list-card funnel-card" aria-label="Funil de agendamento">
    <div class="section-head"><div><h2>Funil de agendamento</h2>
    <p class="muted small">Contagem agregada e anônima, sem IP nem dado de saúde. Conversão total: <strong>${pct(f.conversionRate)}</strong> das visitas.</p></div>
    <div class="row-actions funnel-periods" role="group" aria-label="Período do funil">
      ${[['today','Hoje'],['last7','7 dias'],['last30','30 dias']].map(([k,l]) => `<button type="button" class="btn ${periodKey === k ? 'primary' : ''}" aria-pressed="${periodKey === k}" onclick="setFunnelPeriod('${k}')">${l}</button>`).join('')}
    </div></div>
    <div class="funnel-stages">${stages.map(([label, value, hint]) => `<div class="funnel-stage">
      <div class="funnel-stage-head"><span>${label}</span><strong>${value}</strong></div>
      <div class="funnel-bar" aria-hidden="true"><span style="width:${Math.max(value ? 4 : 0, Math.round((value / max) * 100))}%"></span></div>
      <small class="muted">${hint}</small></div>`).join('')}</div>
    <p class="muted small funnel-note">Só consulta/plano online; manual, teste e saldo restante ficam fora.</p>
  </section>`;
}
window.setFunnelPeriod = (period) => { adminState.funnelPeriod = period; adminDashboard('overview'); };

/* Gráficos do dono (v152): SVG leve, sem biblioteca. Valor no title (passar/tocar). */
const chartDayLabel = (key) => { const [, m, d] = String(key).split('-'); return `${d}/${m}`; };
function barChartSvg(series, { format = (v) => String(v), valueFormat = null, color = '#1f6355', label = '' } = {}) {
  const data = (series || []).map(x => ({ label: x.label, short: x.short || x.label, value: Number(x.value || 0) }));
  if (!data.length || data.every(x => !x.value)) return emptyState('Sem dados ainda', 'Quando houver movimento, o gráfico aparece aqui.');
  const w = 560, h = 190, padB = 28, padT = 24, padX = 26, max = Math.max(...data.map(x => x.value));
  const plotW = w - padX * 2, slot = plotW / data.length, bw = Math.max(3, Math.min(38, slot * 0.58));
  /* Rótulo curto ("05/01") ocupa ~36 unidades; só mostra de N em N pra nunca sobrepor,
     mesmo quando o cartão encolhe no celular (o SVG escala junto). */
  const step = Math.max(1, Math.ceil(40 / slot));
  const grid = [0.5, 1].map(f => {
    const gy = h - padB - f * (h - padB - padT);
    return `<line x1="${padX}" y1="${gy.toFixed(1)}" x2="${w - padX}" y2="${gy.toFixed(1)}" class="chart-grid"></line>`;
  }).join('');
  const bars = data.map((x, i) => {
    const cx = padX + i * slot + slot / 2;
    /* Zero vira uma marquinha no eixo: a série fica contínua e não parece erro. */
    const bh = x.value ? Math.max(4, (x.value / max) * (h - padB - padT)) : 3;
    const bx = cx - bw / 2, by = h - padB - bh;
    const showVal = data.length <= 10;
    const showAxis = i % step === 0 || (i === data.length - 1 && (data.length - 1) % step >= Math.ceil(step / 2));
    const axisX = Math.max(20, Math.min(w - 20, cx));
    return `<g><title>${esc(x.label)}: ${esc(format(x.value))}</title>
      <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${color}"${x.value ? '' : ' opacity="0.28"'}></rect>
      ${showVal ? `<text x="${cx.toFixed(1)}" y="${(by - 6).toFixed(1)}" text-anchor="middle" class="chart-val${x.value ? '' : ' chart-val-zero'}">${esc((valueFormat || format)(x.value))}</text>` : ''}
      ${showAxis ? `<text x="${axisX.toFixed(1)}" y="${h - 9}" text-anchor="middle" class="chart-axis">${esc(x.short)}</text>` : ''}</g>`;
  }).join('');
  return `<svg class="owner-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}: ${esc(data.map(x => `${x.label} ${format(x.value)}`).join(', '))}">${grid}${bars}
    <line x1="${padX}" y1="${h - padB}" x2="${w - padX}" y2="${h - padB}" class="chart-base"></line></svg>`;
}
function hBarChart(rows, { format = (v) => String(v) } = {}) {
  const data = (rows || []).filter(r => r.value !== null && r.value !== undefined);
  if (!data.length || data.every(r => !Number(r.value))) return emptyState('Sem dados ainda', 'Quando houver movimento, o gráfico aparece aqui.');
  const max = Math.max(1, ...data.map(r => Number(r.value || 0)));
  return `<div class="hbar-chart">${data.map(r => `<div class="hbar-row">
    <span class="hbar-label">${esc(r.label)}</span>
    <span class="hbar-track"><span class="hbar-fill" style="width:${Number(r.value) ? Math.max(3, Number(r.value) / max * 100) : 0}%;background:${r.color || '#1f6355'}"></span></span>
    <strong class="hbar-value">${esc(format(Number(r.value || 0)))}</strong></div>`).join('')}</div>`;
}
window.setRevenueDays = (days) => { adminState.revenueDays = days; adminDashboard('overview'); };
function ownerChartsHtml(data) {
  const o = data.ownerSummary; const c = o?.charts;
  if (!c) return '';
  const days = adminState.revenueDays === 7 ? 7 : 30;
  const rev = (c.revenueDaily || []).slice(-days);
  const revTotal = rev.reduce((sum, x) => sum + x.value, 0);
  const done30 = (c.appointmentsDone30 || []).reduce((sum, x) => sum + x.value, 0);
  return `<div class="grid two-cols owner-charts">
    <section class="card" aria-label="Receita por dia">
      <div class="section-head"><div><h3>Receita por dia</h3>
      <p class="muted small">Total ${money(revTotal)} · média ${money(rev.length ? revTotal / rev.length : 0)}/dia</p></div>
      <div class="row-actions chart-toggle" role="group" aria-label="Período da receita">
        ${[7, 30].map(d => `<button type="button" class="btn ${days === d ? 'primary' : ''}" aria-pressed="${days === d}" onclick="setRevenueDays(${d})">${d} dias</button>`).join('')}
      </div></div>
      ${barChartSvg(rev.map(x => ({ label: chartDayLabel(x.date), short: chartDayLabel(x.date), value: x.value })), { format: money, valueFormat: (v) => v ? 'R$ ' + (Math.abs(v) >= 1000 ? (v/1000).toLocaleString('pt-BR',{maximumFractionDigits:1}) + 'k' : Math.round(v)) : '0', label: `Receita dos últimos ${days} dias` })}
    </section>
    <section class="card" aria-label="Consultas nos próximos 7 dias">
      <div class="section-head"><div><h3>Consultas · próximos 7 dias</h3>
      <p class="muted small">Confirmadas e reservadas · ${done30} realizadas/faltas nos últimos 30 dias</p></div>
      <button type="button" class="btn" onclick="adminTab('appointments')">Abrir agenda</button></div>
      ${barChartSvg((c.appointmentsNext7 || []).map(x => ({ label: chartDayLabel(x.date), short: chartDayLabel(x.date), value: x.value })), { color: '#4f7f72', label: 'Consultas nos próximos 7 dias' })}
    </section>
  </div>`;
}
function ownerSummaryHtml(data) {
  const o = data.ownerSummary;
  if (!o) return '';
  const s = data.stats;
  const alerts = data.alerts || [];
  const delta = o.newClientsWeek - o.newClientsPrevWeek;
  const deltaTxt = o.newClientsPrevWeek || o.newClientsWeek
    ? `${delta > 0 ? '▲' : delta < 0 ? '▼' : '='} ${Math.abs(delta)} vs semana anterior (${o.newClientsPrevWeek})`
    : 'sem base de comparação ainda';
  const stat = (label, value, hint, tab) => `<button type="button" class="card kpi" onclick="adminTab('${tab}')"><span class="muted">${label}</span><strong>${value}</strong><small>${hint}</small></button>`;
  return `
  <section class="card owner-needs" aria-label="Precisa de você">
    <div class="section-head"><div><h2>Precisa de você</h2>
    <p class="muted small">Só o que pede decisão ou ação sua agora.</p></div></div>
    ${alerts.length ? `<div class="grid ux-alert-grid">${alerts.map(a => `<button type="button" class="card alert-card ${esc(a.level)}" onclick="adminTab('${esc(a.tab)}')"><strong>${esc(a.title)}</strong><span>${esc(a.detail)}</span></button>`).join('')}</div>`
      : emptyState('Nada travado', 'Nenhum pagamento, consulta ou campanha pedindo decisão agora.')}
  </section>
  <section aria-label="Como está a empresa hoje"><h2 class="owner-h">Como está a empresa hoje</h2>
    <div class="grid ux-kpi-grid">
      ${stat('Consultas hoje', s.appointmentsToday, `${s.appointmentsUpcoming} próximas no total`, 'appointments')}
      ${stat('Receita de hoje', money(o.revenueToday), `Mês: ${money(o.revenueMonth)}`, 'finance')}
      ${stat('A receber vencido', money(o.receivableOverdueAmount), `${o.receivableOverdueCount} conta(s) · próximos 7 dias: ${money(o.receivableDueWeekAmount)}`, 'finance')}
      ${stat('Pagamentos pendentes', s.paymentsPending, `${money(s.paymentsPendingAmount)} aguardando · ${o.paymentsInReview} em revisão`, 'finance')}
    </div>
  </section>
  ${ownerChartsHtml(data)}
  <section aria-label="Está entrando cliente"><h2 class="owner-h">Está entrando cliente?</h2>
    <div class="grid ux-kpi-grid">
      ${stat('Novos pacientes (7 dias)', o.newClientsWeek, deltaTxt, 'clients')}
      ${stat('Primeiras consultas (7 dias)', o.firstAppointmentsWeek, 'primeira vez de cada paciente', 'appointments')}
      ${stat('Sem próxima consulta', o.clientsWithoutNext, 'já consultaram e não têm retorno marcado', 'clients')}
      ${stat('Planos ativos', s.activePlans, `${s.creditsOutstanding} crédito(s) em aberto`, 'finance')}
    </div>
  </section>
  <section class="card" aria-label="Captação">
    <div class="section-head"><div><h2>Captação: enviado × respondido</h2>
    <p class="muted small">Fila não é envio. Resposta de e-mail de empresa ainda não é rastreada pelo sistema.</p></div></div>
    <div class="owner-capture">
      <div><strong>E-mails para empresas</strong><span>${o.outreach.sent} enviados (${o.outreach.sentWeek} nos últimos 7 dias) · ${o.outreach.queued} na fila · ${o.outreach.errors} com erro · ${o.outreach.optedOut} cancelaram</span>
      <button type="button" class="btn" onclick="adminTab('settings')">Ver campanha</button></div>
      <div><strong>WhatsApp da clínica</strong><span>${o.whatsapp.sentWeek} enviadas e ${o.whatsapp.receivedWeek} recebidas (7 dias) · ${o.whatsapp.needsHuman} conversa(s) esperando pessoa · ${o.whatsapp.unread} não lida(s)</span>
      <button type="button" class="btn" onclick="adminTab('whatsapp')">Abrir conversas</button></div>
      <div><strong>Instagram</strong><span>DMs e posts não são medidos dentro deste painel ainda.</span>
      <button type="button" class="btn" onclick="adminTab('marketing')">Ver conteúdo</button></div>
    </div>
  </section>
  <div class="grid two-cols owner-charts">
    <section class="card" aria-label="Novos pacientes por semana">
      <div class="section-head"><div><h3>Novos pacientes por semana</h3>
      <p class="muted small">Últimas 8 semanas (cadastros de pacientes)</p></div></div>
      ${barChartSvg(((o.charts||{}).newClientsWeekly || []).map(x => ({ label: 'semana de ' + chartDayLabel(x.weekStart), short: chartDayLabel(x.weekStart), value: x.value })), { color: '#4f7f72', label: 'Novos pacientes por semana' })}
    </section>
    <section class="card" aria-label="Captação em gráfico">
      <div class="section-head"><div><h3>Captação · últimos 7 dias</h3>
      <p class="muted small">Enviado × respondido. Resposta de e-mail e Instagram ainda não são medidos.</p></div></div>
      ${hBarChart([
        { label: 'E-mails enviados', value: o.outreach.sentWeek, color: '#1f6355' },
        { label: 'WhatsApp enviadas', value: o.whatsapp.sentWeek, color: '#2e8b6e' },
        { label: 'WhatsApp recebidas', value: o.whatsapp.receivedWeek, color: '#d99a16' },
      ])}
    </section>
  </div>
  ${funnelHtml(data)}
  <section class="card owner-health" aria-label="Saúde do sistema">
    <div class="section-head"><div><h2>Saúde do sistema</h2></div></div>
    <ul class="owner-health-list">
      <li><span class="health-dot ok"></span>Site e painel no ar · versão ${esc(o.version || '')}</li>
      <li><span class="health-dot ${data.mercadoPagoConfigured ? 'ok' : 'warn'}"></span>Mercado Pago ${data.mercadoPagoConfigured ? 'configurado' : 'aguardando token'}</li>
      <li><span class="health-dot ${o.emailQueueFailed ? 'warn' : 'ok'}"></span>E-mails automáticos: ${o.emailQueuePending} na fila · ${o.emailQueueFailed} com falha</li>
      <li><span class="health-dot ${o.whatsapp.needsHuman ? 'warn' : 'ok'}"></span>WhatsApp: ${o.whatsapp.needsHuman ? `${o.whatsapp.needsHuman} conversa(s) esperando pessoa` : 'nenhuma conversa esperando pessoa'}</li>
    </ul>
  </section>`;
}
function adminOverview(data) {
  const s = data.stats;
  const canFinance = hasAnyRoleUi(['administrador_geral', 'administrativo']);
  const canReception = hasAnyRoleUi(['administrador_geral', 'recepcao']);
  const scheduleRequests = data.scheduleChangeRequests || [];
  const waitlist = data.waitlistEntries || [];
  const apptLine = (a, showDate = false) => `<div class="psych-row admin-appt-row">
    <div class="psych-row-time"><strong>${fmtTime(a.slot)}</strong><small>${showDate ? fmtDate(a.slot) : '50 min'}</small></div>
    <div class="psych-row-main"><strong>${esc(a.clientName)}</strong>
      <span class="muted small">${esc(a.service)} · ${esc(a.psychologistName || 'Sem atribuição')}${a.sessionLink ? ' · link salvo' : ' · sem link'}</span></div>
    <div class="psych-row-badges">${badge(statusLabel(a.status), a.status)}${a.sessionLink ? badge('Link salvo', 'active') : badge('Sem link', 'pending')}</div>
  </div>`;
  const alerts = data.alerts || [];
  return `${ownerSummaryHtml(data)}
  ${canReception ? `<div class="grid two-cols ux-overview-cols">
    <section class="card ux-list-card"><div class="section-head"><h2>Agenda de hoje</h2><button class="btn" onclick="adminTab('appointments')">Abrir agenda</button></div>
      ${(data.operationToday || []).length ? `<div class="psych-timeline">${data.operationToday.map(a => apptLine(a)).join('')}</div>`
        : emptyState('Nenhuma consulta hoje', 'A agenda de hoje está livre ou ainda sem confirmações.')}
    </section>
    <section class="card ux-list-card"><div class="section-head"><h2>Próximas consultas</h2><button class="btn" onclick="adminTab('appointments')">Ver todas</button></div>
      ${(data.upcoming || []).length ? `<div class="psych-timeline">${data.upcoming.slice(0, 8).map(a => apptLine(a, true)).join('')}</div>`
        : emptyState('Nenhuma consulta futura', 'Quando houver agendamentos, eles aparecem aqui.')}
    </section>
  </div>` : ''}
  ${scheduleRequests.length ? `<section class="card ux-list-card"><div class="section-head"><div><h2>Solicitações de alteração de horário</h2>
    <p class="muted small">Pedidos aguardando autorização e reagendamentos autorizados aguardando contato com o paciente. Você não decide solicitação feita por você.</p></div></div>
    ${scheduleRequests.map(r => `<article class="psych-row"><div class="psych-row-main">
      <strong>${esc(r.clientName)} · ${esc(r.service)}</strong>
      <span class="muted small">${esc(r.psychologistName)} · ${fmtDate(r.currentSlot)} → ${fmtDate(r.requestedSlot)}${r.reason ? ' · ' + esc(r.reason) : ''}</span></div>
      <div class="row-actions">
        ${r.status === 'pending' ? `<button type="button" class="btn primary" onclick="decideScheduleRequest('${r.id}','approve')" ${r.psychologistId === me.id ? 'disabled title="Quem solicitou não decide"' : ''}>Autorizar</button>
        <button type="button" class="btn" onclick="decideScheduleRequest('${r.id}','reject')" ${r.psychologistId === me.id ? 'disabled title="Quem solicitou não decide"' : ''}>Recusar</button>`
        : `${badge('Autorizado · contato com paciente ' + (r.patientContactStatus === 'done' ? 'feito' : 'pendente'), r.patientContactStatus === 'done' ? 'paid' : 'pending')}
        ${r.patientContactStatus !== 'done' ? `<button type="button" class="btn primary" onclick="registerPatientContact('${r.id}','done')">Registrar contato feito</button>` : `<button type="button" class="btn" onclick="registerPatientContact('${r.id}','pending')">Marcar contato pendente</button>`}`}
      </div></article>`).join('')}
  </section>` : ''}
  ${notificationsHtml(data.notifications)}
  <div class="grid ux-kpi-grid ux-kpi-secondary">
    ${canReception ? kpiCard('Clientes', s.clients, `Site + manual · ${money(s.manualPendingAmount || 0)} a receber (manuais futuros)`, 'clients') : ''}
    ${canFinance ? kpiCard('Planos ativos', s.activePlans, `${s.creditsOutstanding} crédito(s) em aberto`, 'finance') : ''}
    ${hasAnyRoleUi(['administrador_geral','rh']) ? kpiCard('Equipe ativa', s.staffActive, `${s.staffPending} aguardando ativação · ${s.psychologistsBookable} psicóloga(s) agendável(is)`, 'team') : ''}
  </div>
  ${canReception ? `<section class="card ux-list-card"><div class="section-head"><div><h2>Lista de espera</h2>
    <p class="muted small">Contatos administrativos aguardando horário. Sem conteúdo clínico.</p></div>
    <button type="button" class="btn primary" onclick="toggleWaitlistForm(true)">+ Adicionar à lista</button></div>
    <div id="waitlistFormBox" hidden>
      <form id="waitlistForm" class="form-grid form-panel">
        <label>Nome<input name="name" required maxlength="160"></label>
        <label>Telefone/WhatsApp<input name="phone" maxlength="40" placeholder="(00) 00000-0000"></label>
        <label>E-mail<input name="email" type="email" placeholder="pessoa@exemplo.com"></label>
        <label>Atendimento<select name="service"><option value="">A definir</option>${['Terapia','Ansiedade','Depressão','Infantil'].map(x => `<option>${x}</option>`).join('')}</select></label>
        <label>Horários preferidos<input name="preferredTimes" maxlength="300" placeholder="Ex.: seg/qua de manhã"></label>
        <label>Observação administrativa<input name="notes" maxlength="500" placeholder="Sem conteúdo clínico"></label>
        <div class="row-actions span-2"><button type="submit" class="btn primary">Salvar na lista</button>
        <button type="button" class="btn" onclick="toggleWaitlistForm(false)">Cancelar</button></div>
      </form>
    </div>
    ${waitlist.length ? waitlist.map(e => `<article class="psych-row"><div class="psych-row-main">
      <strong>${esc(e.name)}</strong><span class="muted small">${esc(e.service || 'Atendimento a definir')} · ${esc(e.phone || e.email || 'sem contato')}${e.preferredTimes ? ' · ' + esc(e.preferredTimes) : ''}</span></div>
      <div class="row-actions">${badge(e.status === 'waiting' ? 'Aguardando' : e.status === 'contacted' ? 'Contatado' : e.status === 'scheduled' ? 'Agendado' : 'Cancelado', e.status === 'waiting' ? 'pending' : 'active')}
      ${e.status === 'waiting' ? `<button type="button" class="btn" onclick="updateWaitlist('${e.id}','contacted')">Marcar contatado</button>` : ''}
      ${e.status !== 'scheduled' && e.status !== 'cancelled' ? `<button type="button" class="btn" onclick="updateWaitlist('${e.id}','scheduled')">Marcar agendado</button>
      <button type="button" class="btn danger-outline" onclick="updateWaitlist('${e.id}','cancelled')">Cancelar</button>` : ''}
      </div></article>`).join('') : emptyState('Lista de espera vazia', 'Adicione pelo botão acima quando alguém aguardar horário.')}
  </section>` : ''}
  ${roleMatrixHtml(data.roleMatrix)}
  <p class="muted small">Banco: ${esc(data.store)} · Mercado Pago: ${data.mercadoPagoConfigured ? 'configurado' : 'aguardando token'} · Sigilo: anotações clínicas ficam somente com a psicóloga responsável.</p>`;
}
function adminAppointments(data) {
  const list = data.appointments || [];
  const psychs = (data.staff || []).filter(u => hasRoleUi('psicologo', u));
  const range = adminState.agendaRange || 'today';
  const filter = data.appointmentsFilter || {};
  const total = data.pagination?.appointments?.total ?? list.length;
  const clientFilter = Boolean(adminState.agendaClientId);
  const clientName = filter.clientName || adminState.agendaClientName || 'cliente';
  const periodLabel = range === 'all' ? 'Todas as datas'
    : range === 'today' ? `Hoje · ${fmtDateOnly(filter.from || dayKey(new Date().toISOString()))}`
    : range === 'next7' ? `Próximos 7 dias · ${fmtDateOnly(filter.from)} a ${fmtDateOnly(filter.to)}`
    : range === 'next30' ? `Próximos 30 dias · ${fmtDateOnly(filter.from)} a ${fmtDateOnly(filter.to)}`
    : filter.from === filter.to ? fmtDateOnly(filter.from) : `${fmtDateOnly(filter.from)} a ${fmtDateOnly(filter.to)}`;
  const hasFilters = adminState.agendaStatus || adminState.agendaPsychologist || clientFilter;
  const chip = (value, label) => `<button type="button" class="chip agenda-range-chip ${range === value ? 'selected' : ''}" aria-pressed="${range === value}" onclick="setAgendaRange('${value}')">${label}</button>`;
  const rows = list.map(a => `<article class="simple-row">
    <div class="simple-row-main">
      <strong>${fmtDate(a.slot)} · ${esc(a.clientName)}</strong>
      <span class="muted small">${esc(a.service)} · ${esc(a.psychologistName || 'Sem profissional')} · ${money(a.price)}${a.remainingDue ? ` · restam ${money(a.remainingDue)}` : ''}</span>
    </div>
    <span class="simple-row-side">${badge(statusLabel(a.status), a.status)}
      <button type="button" class="btn" onclick="openAppointmentDetails('${a.id}')">Detalhes</button></span>
    <template id="appt-detail-${a.id}">
      <dl class="patient-detail-grid">
        <div><dt>Paciente</dt><dd>${esc(a.clientName)}</dd></div>
        <div><dt>Data e horário</dt><dd>${fmtDate(a.slot)} (50 min)</dd></div>
        <div><dt>Atendimento</dt><dd>${esc(a.service)}</dd></div>
        <div><dt>Status</dt><dd>${esc(statusLabel(a.status))}</dd></div>
        <div><dt>Valor</dt><dd>${money(a.price)}${a.paidAmount ? ` · pago ${money(a.paidAmount)}` : ''}${a.remainingDue ? ` · restam ${money(a.remainingDue)}` : ''}${a.refundPendingAmount > 0 ? ` · reembolso pendente ${money(a.refundPendingAmount)}` : ''}</dd></div>
        <div><dt>Link da sessão</dt><dd>${a.sessionLink ? 'Salvo' : 'Ainda não salvo'}</dd></div>
      </dl>
      ${a.manual && a.status !== 'cancelled' && hasAnyRoleUi(['administrador_geral', 'recepcao'])
        ? `<div class="row-actions"><button type="button" class="btn" onclick="editAppointmentPrice('${esc(a.id)}', ${Number(a.price || 0)}, ${Number(a.paidAmount || 0)})">Editar valor</button></div>` : ''}
      <label>Profissional<select onchange="assignPsychologist('${a.id}', this.value)">
        <option value="">Sem atribuição</option>${psychs.map(p => `<option value="${p.id}" ${p.id === a.psychologistId ? 'selected' : ''}>${esc(p.name)} · ${esc(p.crp || '')}</option>`).join('')}</select></label>
      <div class="row-actions">
        ${['confirmed','held'].includes(a.status) ? `${rescheduleBtnHtml(a, { showClient: true })}
        <button class="btn" onclick="receptionSessionLink('${a.id}')">Link da sessão</button>
        <button class="btn" onclick="receptionReminder('${a.id}')">Enviar lembrete</button>
        <button class="btn danger-outline" data-cancel-appt="${a.id}" data-service="${esc(a.service)}" data-slot="${a.slot}" data-status="${a.status}" data-client-name="${esc(a.clientName)}">Cancelar</button>` : ''}
        ${new Date(a.slot) <= new Date() && ['confirmed','held'].includes(a.status) ? `<button class="btn" onclick="receptionAttendance('${a.id}','completed')">Presença</button>
        <button class="btn" onclick="receptionAttendance('${a.id}','no_show')">Falta</button>` : ''}
      </div>
    </template>
  </article>`).join('');
  return `<section class="ux-section" aria-label="Agendamentos">
  ${clientFilter ? `<div class="tool-result agenda-client-filter" role="status">
    <span>Mostrando <strong>todos os agendamentos de ${esc(clientName)}</strong> — todas as datas e todos os status${adminState.agendaStatus || adminState.agendaPsychologist || adminState.agendaQ ? ' (com os filtros abaixo aplicados)' : ''}.</span>
    <button type="button" class="btn" onclick="clearAgendaClientFilter()">Limpar filtro</button>
  </div>` : ''}
  <div class="toolbar card ux-toolbar compact-toolbar agenda-toolbar">
    <div class="agenda-range" role="group" aria-label="Período dos agendamentos">
      ${chip('today', 'Hoje')}${chip('next7', 'Próximos 7 dias')}${chip('next30', 'Próximos 30 dias')}${clientFilter ? chip('all', 'Todas as datas') : ''}${chip('custom', 'Escolher data')}
    </div>
    ${range === 'custom' ? `<div class="agenda-custom-range">
      <label>De<input id="agendaFrom" type="date" value="${esc(adminState.agendaFrom || filter.from || '')}"></label>
      <label>Até<input id="agendaTo" type="date" value="${esc(adminState.agendaTo || filter.to || '')}"></label>
      <button class="btn primary" type="button" onclick="applyAgendaFilters()">Ver período</button>
    </div>` : ''}
    <label class="toolbar-search">Buscar paciente<input id="agendaQ" type="search" value="${esc(adminState.agendaQ)}" placeholder="Nome do paciente" autocomplete="off" onkeydown="if(event.key==='Enter')applyAgendaFilters()"></label>
    <button class="btn" type="button" onclick="toggleFilterBox('agendaFilterExtra', this)" aria-expanded="${hasFilters ? 'true' : 'false'}">Filtrar${hasFilters ? ' •' : ''}</button>
    <button class="btn primary" type="button" onclick="applyAgendaFilters()">Buscar</button>
    <div id="agendaFilterExtra" class="filter-extra" ${hasFilters ? '' : 'hidden'}>
      <label>Status<select id="agendaStatus"><option value="">Todos</option>${['confirmed','held','completed','no_show','cancelled','expired'].map(st => `<option value="${st}" ${st===adminState.agendaStatus?'selected':''}>${statusLabel(st)}</option>`).join('')}</select></label>
      <label>Profissional<select id="agendaPsychologist"><option value="">Todas</option>${psychs.map(p => `<option value="${p.id}" ${p.id===adminState.agendaPsychologist?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label>
      ${(adminState.agendaQ || hasFilters || range !== 'today') ? '<button class="btn" type="button" onclick="clearAgendaFilters()">Limpar filtros e voltar para hoje</button>' : ''}
    </div>
    <p class="muted small agenda-period" role="status">${esc(periodLabel)} · ${total} consulta(s)${clientFilter ? ` de ${esc(clientName)}` : ' neste período'}</p>
  </div>
  ${list.length ? `<div class="simple-list">${rows}</div>` : clientFilter && !adminState.agendaQ && !adminState.agendaStatus && !adminState.agendaPsychologist
    ? emptyState(`Nenhum agendamento de ${clientName}`, 'Esta pessoa ainda não tem consultas registradas. Use “Limpar filtro” para ver a agenda geral.')
    : emptyState('Nenhuma consulta neste período', 'Troque o período acima, ajuste a busca ou use “+ Novo agendamento”.')}
  ${paginationHtml(data.pagination?.appointments, 'adminPage', 'appointments', 'consultas')}
  </section>`;
}
/* v102: editar valor da consulta manual (ex.: R$ 160 → R$ 130).
   Saldo/contas a receber sincronizam no servidor sem duplicar;
   valor menor que o já pago não mexe no pagamento realizado —
   a diferença vira reembolso pendente, com alerta antes de salvar. */
window.editAppointmentPrice = async (id, currentPrice = 0, paidAmount = 0) => {
  const raw = await promptModal({
    title: 'Editar valor da consulta',
    label: `Novo valor (R$)${paidAmount > 0 ? ` · já pago: ${money(paidAmount)}` : ''}`,
    inputType: 'number', required: true, confirmLabel: 'Salvar valor',
    initialValue: Number(currentPrice || 0).toFixed(2),
  });
  if (raw === null || raw === '') return;
  const price = Number(String(raw).replace(',', '.'));
  if (!Number.isFinite(price) || price < 0) return toast('Informe um valor válido.');
  if (Math.abs(price - Number(currentPrice || 0)) < 0.005) return toast('O valor continua o mesmo.');
  if (price < paidAmount) {
    const diff = Math.round((paidAmount - price) * 100) / 100;
    if (!await confirmModal(`Atenção: o paciente já pagou ${money(paidAmount)} e o novo valor é ${money(price)}.\n\nO pagamento realizado não será alterado. A diferença de ${money(diff)} ficará como reembolso pendente em Financeiro → Reembolsos (contas a pagar), para devolver ao paciente.\n\nSalvar mesmo assim?`, { confirmLabel: 'Salvar e gerar reembolso pendente' })) return;
  }
  try {
    const out = await api(`/api/manual-appointments/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: JSON.stringify({ price, sendEmail: false }),
    });
    toast(out.warning || out.message || 'Valor atualizado.');
    if (adminState.tab === 'appointments') await adminDashboard('appointments');
    else if (adminState.expandedClientId) {
      try { adminState.clientDetail = await api(`/api/admin/clients/${encodeURIComponent(adminState.expandedClientId)}`); } catch (_) {}
      await refreshClientsScreen();
    } else await refreshManualPatients();
  } catch (e) { toast(e.message); }
};
window.openAppointmentDetails = (id) => {
  const tpl = document.getElementById('appt-detail-' + id);
  if (!tpl) return;
  const box = document.createElement('div');
  box.className = 'appt-detail-box';
  box.appendChild(tpl.content.cloneNode(true));
  openNodeModal(box, { title: 'Detalhes da consulta', wide: true });
};
window.toggleFilterBox = (id, btn) => {
  const el = document.getElementById(id);
  if (!el) return;
  el.hidden = !el.hidden;
  if (btn) btn.setAttribute('aria-expanded', String(!el.hidden));
};
/* Recepção: novo agendamento escolhendo o cliente (referência:
   cliente -> psicólogo -> data/hora -> tipo -> valor -> pago/método).
   Cliente novo pode ser cadastrado e já agendado em seguida. */
window.openReceptionSchedule = async () => {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay action-modal-overlay';
  overlay.innerHTML = `<div class="modal-card action-modal-card rs-card" role="dialog" aria-modal="true" aria-label="Novo agendamento">
    <div class="action-modal-head"><h2>Novo agendamento</h2>
    <p class="muted small">Selecione o paciente. Depois você define psicóloga/o, data, horário, atendimento, valor e pagamento.</p></div>
    <div class="rs-select-wrap">
      <span class="rs-select-label" id="rsSelectLabel">Paciente</span>
      <button type="button" class="rs-select" id="rsSelect" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="rsSelectLabel rsSelectText">
        <span class="rs-select-text" id="rsSelectText">Selecione o paciente</span>
        <span class="rs-select-chevron" aria-hidden="true">▾</span>
      </button>
      <div class="rs-dropdown" id="rsDropdown" hidden>
        <label class="rs-search">Buscar paciente<input id="rsQ" type="search" placeholder="Nome, telefone ou e-mail" autocomplete="off" enterkeyhint="search"></label>
        <p class="muted small rs-meta" id="rsMeta" role="status">Digite pelo menos 2 letras ou números para buscar.</p>
        <div id="rsResults" class="rs-list" role="listbox" aria-label="Pacientes encontrados"></div>
        <button type="button" class="btn rs-more" id="rsMore" hidden>Carregar mais</button>
      </div>
    </div>
    <div class="row-actions rs-footer"><button type="button" class="btn" id="rsNew">+ Cadastrar cliente novo</button>
    <button type="button" class="btn primary" id="rsContinue" disabled>Continuar</button></div>
  </div>`;
  mountModal(overlay);
  const selectBtn = overlay.querySelector('#rsSelect');
  const selectText = overlay.querySelector('#rsSelectText');
  const dropdown = overlay.querySelector('#rsDropdown');
  const input = overlay.querySelector('#rsQ');
  const results = overlay.querySelector('#rsResults');
  const meta = overlay.querySelector('#rsMeta');
  const moreBtn = overlay.querySelector('#rsMore');
  const continueBtn = overlay.querySelector('#rsContinue');
  const byId = new Map();
  let selected = null;
  let page = 0, hasNext = false, loading = false, seq = 0, shown = 0, total = 0;
  const setDropdown = (open) => {
    dropdown.hidden = !open;
    selectBtn.setAttribute('aria-expanded', String(open));
    selectBtn.classList.toggle('is-open', open);
    if (open) setTimeout(() => { try { input.focus({ preventScroll: true }); } catch (_) {} }, 50);
  };
  selectBtn.addEventListener('click', () => setDropdown(dropdown.hidden));
  const rowHtml = (c) => `<button type="button" class="rs-row" role="option" aria-selected="${selected && String(selected.id) === String(c.id) ? 'true' : 'false'}" data-rs-client="${esc(c.id)}">
      <span class="rs-row-main"><strong>${esc(c.name)}</strong>
      <span>${esc([c.phone, c.email].filter(Boolean).join(' · ') || 'Sem contato')}</span></span>
      <span class="rs-row-check" aria-hidden="true">${selected && String(selected.id) === String(c.id) ? '✓' : ''}</span></button>`;
  const bindPicks = () => results.querySelectorAll('[data-rs-client]').forEach(btn => {
    if (btn.dataset.bound) return; btn.dataset.bound = '1';
    btn.addEventListener('click', () => {
      selected = byId.get(String(btn.dataset.rsClient)) || null;
      if (!selected) return;
      selectText.textContent = selected.name;
      selectBtn.classList.add('has-value');
      continueBtn.disabled = false;
      setDropdown(false);
      selectBtn.focus();
    });
  });
  const load = async (reset = true) => {
    const q = input.value.trim();
    if (q.replace(/\s/g, '').length < 2) {
      seq++; page = 0; hasNext = false; shown = 0; total = 0; byId.clear();
      results.innerHTML = '';
      meta.textContent = 'Digite pelo menos 2 letras ou números para buscar.';
      moreBtn.hidden = true;
      return;
    }
    if (loading && !reset) return;
    const mySeq = ++seq;
    loading = true;
    moreBtn.disabled = true;
    if (reset) { page = 0; shown = 0; byId.clear(); results.innerHTML = '<p class="muted small rs-empty">Buscando…</p>'; }
    try {
      const params = new URLSearchParams({ view: 'clients', clientsLimit: '30', clientsPage: String(page + 1), clientsQ: q, clientsStatus: 'active' });
      const data = await api(`/api/admin/overview?${params}`);
      if (mySeq !== seq) return;
      const clients = (data.clients || []).filter(c => !c.archived && c.active !== false);
      const pg = data.pagination?.clients || {};
      page = pg.page || page + 1; total = pg.total ?? clients.length; hasNext = Boolean(pg.hasNext);
      clients.forEach(c => byId.set(String(c.id), c));
      const html = clients.map(rowHtml).join('');
      if (reset) results.innerHTML = html || '<p class="muted small rs-empty">Nenhum paciente encontrado. Confira a busca ou cadastre um cliente novo.</p>';
      else results.insertAdjacentHTML('beforeend', html);
      shown += clients.length;
      bindPicks();
      meta.textContent = total ? `${total} paciente(s) em ordem alfabética · mostrando ${shown}` : 'Nenhum paciente encontrado.';
      moreBtn.hidden = !hasNext;
      moreBtn.textContent = hasNext ? `Carregar mais (${shown} de ${total})` : 'Carregar mais';
    } catch (e) {
      if (mySeq === seq) { results.innerHTML = `<p class="error small rs-empty">${esc(e.message)}</p>`; moreBtn.hidden = true; }
    } finally {
      if (mySeq === seq) { loading = false; moreBtn.disabled = false; }
    }
  };
  let timer = null;
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load(true), 300); });
  moreBtn.addEventListener('click', () => load(false));
  continueBtn.addEventListener('click', () => {
    if (!selected) return;
    unmountModal(overlay);
    openManualScheduleModal(selected);
  });
  overlay.querySelector('#rsNew').addEventListener('click', async () => { unmountModal(overlay); await window.adminNewPatient(); });
};
/* Clientes unificados: site + cadastro manual na mesma lista/ficha.
   Origem é só um selo discreto (Site/Manual). Cadastro manual entra
   como cliente normal e, se depois criar login com o mesmo e-mail,
   o histórico é vinculado no mesmo registro. */
const psychClientState = { q: '', origin: '', status: '', page: 1 };
const clientOriginOf = (c) => c.origin || (c.manual ? 'manual' : 'site');
const clientOriginBadge = (c) => badge(clientOriginOf(c) === 'manual' ? 'Manual' : 'Site', clientOriginOf(c) === 'manual' ? 'origin-manual' : 'origin-site');
function unifiedClientCardHtml(c, { psych = false } = {}) {
  const expanded = String(adminState.expandedClientId || '') === String(c.id)
    || (manualState.markPaidFor || '').startsWith(`${c.id}:`);
  const detail = expanded && adminState.clientDetail && String(adminState.clientDetail.client?.id || '') === String(c.id)
    ? adminState.clientDetail : null;
  const d = detail ? { ...c, ...detail.client } : c;
  const appts = detail ? (detail.appointments || []) : (c.appointments || []);
  const payments = detail ? (detail.payments || []) : [];
  const perms = detail?.permissions || {};
  const archived = Boolean(c.archived || d.archived);
  const line = [c.cpfMasked ? `CPF ${c.cpfMasked}` : null, fmtPhone(c.phone) || 'Sem telefone', c.email || 'Sem e-mail'].filter(Boolean).join(' · ');
  const next = c.nextAppointmentAt ? fmtDate(c.nextAppointmentAt) : 'Sem próxima consulta';
  const canEditAdmin = hasAnyRoleUi(['administrador_geral', 'recepcao']);
  const editForm = expanded && adminState.clientEditOpen && canEditAdmin ? `
    <form id="clientEditForm" class="form-grid form-panel" data-client-id="${esc(c.id)}">
      <label>Nome completo<input name="name" required maxlength="160" autocomplete="name" value="${esc(d.name || '')}" placeholder="Nome completo"></label>
      <label>Telefone/WhatsApp<input name="phone" type="tel" autocomplete="tel" value="${esc(d.phone || '')}" placeholder="(00) 00000-0000"></label>
      <label>E-mail${d.hasLogin ? ' de acesso' : ''}<input name="email" type="email" autocomplete="email" value="${esc(d.email || '')}" ${d.hasLogin && !hasRoleUi('administrador_geral') ? 'disabled' : ''} placeholder="cliente@exemplo.com"></label>
      <label class="check"><input type="checkbox" name="active" ${d.active === false ? '' : 'checked'}> <span>Cliente ativo</span></label>
      <p class="error small span-2" id="clientEditError" role="alert"></p>
      <div class="row-actions span-2"><button type="submit" class="btn primary">Salvar alterações</button>
      <button type="button" class="btn" onclick="toggleClientEdit(false)">Cancelar</button></div>
    </form>` : '';
  const apptHtml = (a) => a.manual ? manualApptHtml({ ...c, ...d }, a) : `<li class="manual-appt">
      <div class="manual-appt-main"><strong>${esc(a.service || 'Consulta')}</strong>
      <span class="muted small">${fmtDate(a.slot)}${a.psychologistName ? ` · ${esc(a.psychologistName)}` : ''} · ${money(a.price || 0)}${a.remainingDue > 0 ? ` · restam ${money(a.remainingDue)}` : ''}</span></div>
      <span class="row-actions">${badge(a.paymentStatus === 'paid' ? 'Pago' : 'Não pago', a.paymentStatus === 'paid' ? 'paid' : 'pending')}${badge(statusLabel(a.status), a.status)}</span>
    </li>`;
  return `<article class="patient-row${archived ? ' is-archived' : ''}${expanded ? ' is-open' : ''}">
    <div class="patient-row-main patient-row-phonebook">
      <div class="patient-row-name"><strong>${esc(c.name)}</strong><span class="muted small">${esc(line)}</span></div>
      <span class="patient-row-status">${clientOriginBadge(c)}${archived ? badge('Arquivado', 'inactive') : c.active === false ? badge('Inativo', 'inactive') : ''}${c.pendingAmount > 0 ? badge(`${money(c.pendingAmount)} a receber`, 'pending') : ''}</span>
      <div class="row-actions patient-row-actions">
        <button type="button" class="btn" onclick="toggleClientDetails('${esc(c.id)}')" aria-expanded="${expanded}">${expanded ? 'Fechar' : 'Detalhes'}</button>
      </div>
    </div>
    ${expanded ? `<div class="patient-row-details">
      ${manualState.flash ? `<p class="tool-result manual-flash" role="status">✓ ${esc(manualState.flash)} Salvo em Clientes — você pode agendar a consulta agora.</p>` : ''}
      <div class="row-actions ficha-actions">
        ${!archived && (perms.canSchedule !== false) ? `<button type="button" class="btn primary" data-manual-action="schedule" data-id="${esc(c.id)}">Agendar consulta</button>` : ''}
        ${canEditAdmin ? `<button type="button" class="btn" onclick="toggleClientEdit(true)">Editar</button>` : ''}
        ${psych && clientOriginOf(c) === 'manual' ? `<button type="button" class="btn" data-manual-action="edit" data-id="${esc(c.id)}">Editar</button>` : ''}
        ${clientOriginOf(c) === 'manual' && !c.hasLogin && (perms.canArchive !== false)
          ? (archived
            ? `<button type="button" class="btn" data-manual-action="unarchive" data-id="${esc(c.id)}">Desarquivar</button>`
            : `<button type="button" class="btn danger-outline" data-manual-action="archive" data-id="${esc(c.id)}">Arquivar</button>`)
          : ''}
      </div>
      <dl class="patient-detail-grid">
        <div><dt>Origem</dt><dd>${clientOriginOf(c) === 'manual' ? 'Cadastro manual' : 'Cadastro pelo site'}${d.hasLogin ? ' · com login' : ' · sem login'}${(d.duplicateCount || c.duplicateCount) > 1 ? ' · registros vinculados exibidos juntos' : ''}</dd></div>
        ${(d.cpf || d.cpfMasked) ? `<div><dt>CPF</dt><dd>${esc(d.cpf || d.cpfMasked)}</dd></div>` : ''}
        ${d.birthDate ? `<div><dt>Data de nascimento</dt><dd>${esc(fmtDateOnly(d.birthDate))}${d.age != null ? ` · ${d.age} ano(s)` : ''}</dd></div>` : ''}
        <div><dt>Ativo</dt><dd>${archived || d.active === false ? 'Não' : 'Sim'}</dd></div>
        <div><dt>Telefone</dt><dd>${esc(fmtPhone(d.phone) || 'Não informado')}</dd></div>
        <div><dt>E-mail</dt><dd>${esc(d.email || 'Não informado')}</dd></div>
        ${d.address ? `<div class="span-2"><dt>Endereço</dt><dd>${esc(d.address)}</dd></div>` : ''}
        <div><dt>Próxima consulta</dt><dd>${esc(next)}</dd></div>
        <div><dt>Cadastro</dt><dd>${esc(fmtDateOnly(c.createdAt))}</dd></div>
        ${d.assignedPsychologistName ? `<div><dt>Psicóloga/o atribuída/o</dt><dd>${esc(d.assignedPsychologistName)}</dd></div>` : ''}
      </dl>
      <p class="muted small">${d.stats ? `Estatísticas: ${d.stats.total ?? d.stats.totalAppointments ?? 0} consulta(s) · ${d.stats.completed} realizada(s) · ${d.stats.noShows} falta(s) · ${d.stats.cancelled} cancelada(s) · ${d.stats.upcoming} futura(s) · ${money(d.stats.totalPaid)} pago · ${money(d.stats.pending ?? d.stats.pendingAmount ?? 0)} pendente${d.stats.lastAppointmentAt ? ` · última em ${fmtDate(d.stats.lastAppointmentAt)}` : ''}` : `${c.appointmentsCount || 0} consulta(s) · ${c.upcomingCount || 0} futura(s) · ${money(c.totalPaid || 0)} pago`} · ${c.creditsRemaining || 0} crédito(s) de plano</p>
      ${(d.adminNotes || d.notesAdmin) ? `<p class="manual-notes"><span class="muted small">Observações administrativas</span><br>${esc(d.adminNotes || d.notesAdmin)}</p>` : ''}
      <div class="row-actions">
        ${hasAnyRoleUi(['administrador_geral', 'psicologo']) ? `<button type="button" class="btn" data-patient-files="${esc(c.id)}" data-patient-name="${esc(c.name || 'Paciente')}">Arquivos</button>` : ''}
        ${!psych ? `<button type="button" class="btn" onclick="viewClientAppointments('${esc(c.id)}')">Ver agendamentos</button>` : ''}
      </div>
      ${editForm}
      ${appts.length ? `<h4 class="manual-appts-title">Consultas (${appts.length})</h4>
        <ul class="manual-appts">${appts.slice(0, 10).map(apptHtml).join('')}</ul>
        ${appts.length > 10 ? `<p class="muted small">Mostrando as 10 consultas mais recentes.</p>` : ''}`
        : `<p class="muted small">${detail ? 'Nenhuma consulta registrada ainda.' : 'Carregando ficha…'}</p>`}
      ${payments.length ? `<h4 class="manual-appts-title">Pagamentos (${payments.length})</h4>
        <ul class="manual-appts">${payments.slice(0, 10).map(pay => `<li class="manual-appt"><div class="manual-appt-main"><strong>${money(pay.amount)}</strong><span class="muted small">${esc(pay.description || 'Pagamento')} · ${fmtDate(pay.paidAt || pay.createdAt)}</span></div>${badge(statusLabel(pay.status), pay.status)}</li>`).join('')}</ul>` : ''}
    </div>` : ''}
  </article>`;
}
function unifiedClientsToolbarHtml(state) {
  const hasFilters = state.origin || state.status;
  return `<div class="toolbar card ux-toolbar clients-toolbar compact-toolbar">
    <label class="toolbar-search">Buscar cliente<input id="clientQ" type="search" value="${esc(state.q)}" placeholder="Nome, telefone ou e-mail" autocomplete="off" onkeydown="if(event.key==='Enter')applyClientFilter()"></label>
    <button class="btn" type="button" onclick="toggleFilterBox('clientFilterExtra', this)" aria-expanded="${hasFilters ? 'true' : 'false'}">Filtrar${hasFilters ? ' •' : ''}</button>
    <button class="btn primary" type="button" onclick="applyClientFilter()">Buscar</button>
    <div id="clientFilterExtra" class="filter-extra" ${hasFilters ? '' : 'hidden'}>
    <label>Origem<select id="clientOrigin">
      <option value="" ${!state.origin ? 'selected' : ''}>Site e manual</option>
      <option value="site" ${state.origin === 'site' ? 'selected' : ''}>Site</option>
      <option value="manual" ${state.origin === 'manual' ? 'selected' : ''}>Manual</option></select></label>
    <label>Status<select id="clientStatus">
      <option value="" ${!state.status ? 'selected' : ''}>Ativos</option>
      <option value="active" ${state.status === 'active' ? 'selected' : ''}>Ativos (com/sem login)</option>
      <option value="inactive" ${state.status === 'inactive' ? 'selected' : ''}>Inativos</option>
      <option value="archived" ${state.status === 'archived' ? 'selected' : ''}>Arquivados</option>
      <option value="all" ${state.status === 'all' ? 'selected' : ''}>Todos</option></select></label>
    ${(state.q || hasFilters) ? '<button class="btn" type="button" onclick="clearClientFilters()">Limpar filtros</button>' : ''}
    </div>
  </div>`;
}
function adminClients(data) {
  const list = data.clients || [];
  manualState.patients = list;
  manualState.permissions = { canCreate: true, canEdit: true, canSchedule: true, canMarkPaid: true };
  return `<section class="ux-section" id="manualPatientsRoot" aria-label="Clientes">
    ${manualState.flash ? `<p class="tool-result manual-flash" role="status">${esc(manualState.flash)}</p>` : ''}
    ${unifiedClientsToolbarHtml({ q: adminState.clientQ, origin: adminState.clientOrigin, status: adminState.clientStatus })}
    ${manualState.formOpen ? manualPatientFormHtml() : ''}
    ${list.length ? `<p class="muted small">${data.pagination?.clients?.total ?? list.length} cliente(s)</p><div class="patient-list">${list.map(c => unifiedClientCardHtml(c)).join('')}</div>`
      : emptyState('Nenhum cliente encontrado', 'Ajuste a busca/filtros ou cadastre um cliente pelo botão acima.')}
    ${paginationHtml(data.pagination?.clients, 'adminPage', 'clients', 'clientes')}
  </section>`;
}
async function psychologistClientsSection() {
  const params = new URLSearchParams({ page: String(psychClientState.page || 1), limit: '20' });
  if (psychClientState.q.trim()) params.set('q', psychClientState.q.trim());
  if (psychClientState.origin) params.set('origin', psychClientState.origin);
  if (psychClientState.status) params.set('status', psychClientState.status);
  let out;
  try { out = await api(`/api/psychologist/patients?${params}`); }
  catch (e) {
    return `<section class="ux-section" id="manualPatientsRoot">${emptyState('Não foi possível carregar os clientes', e.message)}</section>`;
  }
  const list = out.patients || out.clients || [];
  manualState.patients = list;
  manualState.permissions = out.permissions || { canCreate: true, canEdit: true, canSchedule: true, canMarkPaid: true };
  return `<section class="ux-section" id="manualPatientsRoot" aria-label="Clientes">
    <div class="row-actions simple-actions"><button type="button" class="btn primary" data-manual-action="new">+ Cadastrar cliente</button></div>
    ${manualState.flash ? `<p class="tool-result manual-flash" role="status">${esc(manualState.flash)}</p>` : ''}
    ${unifiedClientsToolbarHtml(psychClientState)}
    ${manualState.formOpen ? manualPatientFormHtml() : ''}
    ${list.length ? `<p class="muted small">${out.pagination?.total ?? list.length} cliente(s)</p><div class="patient-list">${list.map(c => unifiedClientCardHtml(c, { psych: true })).join('')}</div>`
      : emptyState('Nenhum cliente atribuído encontrado', 'Ajuste a busca/filtros ou cadastre um cliente pelo botão acima.')}
    ${paginationHtml(out.pagination, 'psychClientPage', 'clients', 'clientes')}
  </section>`;
}
function adminFinance(data) {
  const s = data.stats;
  const tab = ['summary','payments','receivable','payable','refunds','plans','expenses','cashflow'].includes(adminState.financeTab) ? adminState.financeTab : 'summary';
  const regularPayments = (data.payments || []).filter(p => p.type !== 'test_product');
  const testPayments = (data.payments || []).filter(p => p.type === 'test_product');
  const payRow = p => {
    const flags = [
      p.needsRefundReview ? badge('Revisão de reembolso', 'cancelled') : '',
      p.activeReversalAmount > 0 ? badge(`Estorno ${money(p.activeReversalAmount)}`, 'cancelled') : '',
      p.refundedAmount > 0 ? badge(`Reembolsado ${money(p.refundedAmount)}`, 'pending') : '',
      p.mpFeeAmount != null ? `<span class="muted small">taxa MP ${money(p.mpFeeAmount)}${p.mpNetAmount != null ? ` · líquido ${money(p.mpNetAmount)}` : ''}</span>` : '',
    ].filter(Boolean).join('<br>');
    const actions = [
      p.status === 'pending' ? `<button class="btn" onclick="confirmPayment('${p.id}')">Confirmar manualmente</button>` : '',
      p.needsRefundReview ? `<button class="btn primary" onclick="resolvePaymentReview('${p.id}')">Resolver revisão</button>` : '',
    ].filter(Boolean).join('');
    return `<tr>${td('Cliente', `<strong>${esc(p.clientName || 'Cliente')}</strong>${p.description ? `<br><span class="muted small">${esc(p.description)}</span>` : ''}`)}${td('Pago em', p.paidAt ? fmtDate(p.paidAt) : fmtDate(p.createdAt))}${td('Valor', `<strong>${money(p.amount)}</strong>`)}${td('Status', `${badge(statusLabel(p.status), p.status)}${flags ? `<br>${flags}` : ''}`)}${td('Ações', actions ? `<div class="row-actions">${actions}</div>` : '<span class="muted">Histórico</span>')}</tr>`;
  };
  const testPayRows = testPayments.map(p => `<tr>${td('Data', fmtDate(p.paidAt || p.createdAt))}${td('Descrição', 'Produto de teste interno')}${td('Valor', money(p.amount))}${td('Status', badge(p.status === 'paid' ? 'Teste confirmado' : statusLabel(p.status), p.status))}${td('Ações', p.status === 'pending' ? `<button class="btn" onclick="confirmPayment('${p.id}')">Confirmar manualmente</button>` : '<span class="muted">—</span>')}</tr>`);
  window._financePlans = data.userPlans || [];
  const planRows = (data.userPlans || []).map(p => `<tr>${td('Cliente', `<strong>${esc(p.clientName || 'Cliente')}</strong>`)}${td('Plano', esc(p.planName))}${td('Status', badge(statusLabel(p.status), p.status))}${td('Créditos', `${p.creditsRemaining || 0}/${p.creditsTotal || 0}`)}${td('Validade', p.expiresAt ? fmtDateOnly(p.expiresAt) : 'Após confirmação')}${td('Valor', money(p.price))}${td('Ações', ['active','review'].includes(p.status) ? `<button class="btn danger-outline" onclick="cancelUserPlan('${p.id}')">Cancelar plano</button>` : '<span class="muted">—</span>')}</tr>`);
  window._financeEntries = data.financeEntries || [];
  const entryRows = (data.financeEntries || []).map(e => `<tr>${td('Selecionar', e.status === 'pending' ? `<label class="check"><input type="checkbox" class="finance-bulk-check" value="${e.id}" data-type="${e.type}" aria-label="Selecionar lançamento ${esc(e.description)}"></label>` : '—')}${td('Vencimento', fmtDateOnly(e.dueDate || e.date))}${td('Tipo', e.type === 'revenue' ? 'Receita' : 'Despesa')}${td('Descrição', `<strong>${esc(e.description)}</strong>${e.observations ? `<br><span class="muted small">${esc(e.observations)}</span>` : ''}${e.paymentMethod ? `<br><span class="muted small">${esc(MANUAL_METHOD_LABELS[e.paymentMethod] || e.paymentMethod)}</span>` : ''}`)}${td('Categoria', esc(e.category || '—'))}${td('Valor', `<strong>${money(e.amount)}</strong>`)}${td('Status', badge(e.status === 'paid' ? (e.type === 'revenue' ? 'Recebido' : 'Pago') : e.status === 'cancelled' ? 'Cancelado' : 'Pendente', e.status))}${td('Ações', e.status === 'cancelled' ? '<span class="muted">Cancelado (auditoria)</span>' : `<div class="row-actions"><button class="btn" onclick="setFinanceEntryStatus('${e.id}','${e.status === 'paid' ? 'pending' : 'paid'}')">${e.status === 'paid' ? 'Reabrir' : e.type === 'revenue' ? 'Baixar como recebido' : 'Baixar como pago'}</button>
      <button class="btn" onclick="editFinanceEntry('${e.id}')">Editar</button>
      ${e.receipt ? `<a class="btn" href="/api/admin/finance-entries/${e.id}/receipt" download>Comprovante</a><button class="btn" onclick="uploadFinanceReceipt('${e.id}', true)">Substituir comprovante</button><button class="btn" onclick="deleteFinanceReceipt('${e.id}')">Remover comprovante</button>` : `<button class="btn" onclick="uploadFinanceReceipt('${e.id}')">Anexar comprovante</button>`}
      ${e.appointmentId ? '' : `<button class="btn danger-outline" onclick="deleteFinanceEntry('${e.id}')">Excluir</button>`}</div>`)}</tr>`);
  const refundsPending = pendingRefundsOf(data);
  const refundsTotal = s.refundsPendingAmount ?? refundsPending.reduce((sum, r) => sum + r.amount, 0);
  const refundRows = refundsPending.map(r => `<tr>${td('Cliente', `<strong>${esc(r.clientName)}</strong>${r.service ? `<br><span class="muted small">${esc(r.service)}</span>` : ''}`)}${td('Consulta cancelada', r.slot ? fmtDate(r.slot) : '—')}${td('Cancelamento', r.cancelledAt ? fmtDate(r.cancelledAt) : '—')}${td('Valor a reembolsar', `<strong>${money(r.amount)}</strong>${r.policy ? `<br><span class="muted small">${esc(r.policy)}</span>` : ''}`)}${td('Status', badge('Reembolso pendente', 'pending'))}${td('Ações', `<button type="button" class="btn primary" data-admin-action="refund" data-appointment-id="${esc(r.id)}" data-amount="${r.amount}" data-client-name="${esc(r.clientName)}" data-slot="${esc(r.slot)}">Registrar / executar</button>`)}</tr>`);
  const tabs = [['summary','Resumo'],['payments','Pagamentos'],['receivable','A receber'],['payable','A pagar'],['refunds','Reembolsos'],['plans','Planos'],['expenses','Despesas'],['cashflow','Fluxo e DRE']];
  const tabNav = `<nav class="finance-tabs" aria-label="Áreas do financeiro">${tabs.map(([v,l]) => `<button type="button" class="${v===tab?'active':''}" aria-current="${v===tab?'page':'false'}" onclick="financeTab('${v}')">${l}${v==='refunds' && s.refundsPending ? ` <span class="finance-tab-count">${s.refundsPending}</span>` : ''}${v==='receivable' && s.paymentsPending ? ` <span class="finance-tab-count">${s.paymentsPending}</span>` : ''}</button>`).join('')}</nav>`;
  const head = (title, text, action='') => `<div class="section-head finance-head"><div><h2>${title}</h2><p class="muted">${text}</p></div>${action}</div>`;

  const report = data.financeReport || { cashflow:{inflow:0,outflow:0,net:0,months:[]}, categories:[], payable:{total:0,overdue:0,due7:0,count:0,items:[]}, receivable:{total:0,overdue:0,due7:0,count:0,items:[]}, dre:{revenue:0,refunds:0,expenses:0,result:0,margin:null}, health:{score:0,label:'Sem dados',projectedNet:0} };
  const monthLabel = (key) => { const [y,m] = String(key).split('-'); return `${['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'][Number(m)-1] || m}/${String(y).slice(2)}`; };
  const maxMonth = Math.max(1, ...(report.cashflow.months || []).flatMap(m => [m.inflow, m.outflow]));
  const moneyShort = (v) => { const n = Number(v || 0); if (!n) return '0'; if (Math.abs(n) >= 1000) return (n/1000).toLocaleString('pt-BR',{maximumFractionDigits:1}) + 'k'; return String(Math.round(n)); };
  const chartMonths = report.cashflow.months || [];
  const chartHtml = chartMonths.some(m => m.inflow || m.outflow)
    ? `<div class="fin-chart" role="img" aria-label="Gráfico de entradas e saídas dos últimos seis meses. ${chartMonths.map(m => `${monthLabel(m.month)}: entrou ${money(m.inflow)}, saiu ${money(m.outflow)}, saldo ${money(m.net)}`).join('. ')}">
        <div class="fin-chart-grid" aria-hidden="true"><span>${moneyShort(maxMonth)}</span><span>${moneyShort(maxMonth/2)}</span><span>0</span></div>
        <div class="fin-chart-cols">${chartMonths.map(m => `<div class="fin-chart-col">
          <div class="fin-bars">
            <span class="fin-bar-wrap"><em class="fin-bar-val in">${m.inflow ? moneyShort(m.inflow) : ''}</em><span class="fin-bar in" style="height:${m.inflow ? Math.max(3, m.inflow/maxMonth*100) : 0}%"></span></span>
            <span class="fin-bar-wrap"><em class="fin-bar-val out">${m.outflow ? moneyShort(m.outflow) : ''}</em><span class="fin-bar out" style="height:${m.outflow ? Math.max(3, m.outflow/maxMonth*100) : 0}%"></span></span>
          </div>
          <small>${monthLabel(m.month)}</small>
          <strong class="fin-chart-net ${m.net<0?'neg':'pos'}">${m.net>0?'+':''}${moneyShort(m.net)}</strong>
        </div>`).join('')}</div>
      </div>
      <p class="finance-legend"><span class="legend-in"></span>Entrou <span class="legend-out"></span>Saiu <span class="fin-legend-note">valores em R$ (k = mil) · embaixo, saldo do mês</span></p>`
    : emptyState('Ainda sem movimento', 'Quando entrar ou sair dinheiro, o gráfico dos últimos 6 meses aparece aqui.');
  const categoriesHtml = report.categories?.length ? `<div class="finance-categories">${report.categories.map(c => { const max = Math.max(1, ...report.categories.map(x=>x.total)); return `<div class="finance-category"><div><strong>${esc(c.name)}</strong><small>${c.count} lançamento(s) · pago ${money(c.paid)} · pendente ${money(c.pending)}</small></div><div class="finance-category-track"><span style="width:${Math.max(2,c.total/max*100)}%"></span></div><strong>${money(c.total)}</strong></div>`; }).join('')}</div>` : emptyState('Sem categorias ainda', 'Categorize as despesas para enxergar para onde o dinheiro está indo.');
  const dueBadge = (item) => item.dueState === 'overdue' ? badge('Vencido','cancelled') : item.dueState === 'due7' ? badge('Vence em até 7 dias','pending') : badge('Futuro','active');
  const itemRows = (items) => (items || []).filter(item => !adminState.financeItemQ || `${item.title} ${item.category}`.toLowerCase().includes(adminState.financeItemQ.toLowerCase())).map(item => `<tr>${td('Selecionar', item.kind === 'entry' ? `<label class="check"><input type="checkbox" class="finance-bulk-check" value="${item.id}" data-type="${tab === 'receivable' ? 'revenue' : 'expense'}" aria-label="Selecionar ${esc(item.title)}"></label>` : '—')}${td('Vencimento', fmtDateOnly(item.dueDate))}${td('Descrição', `<strong>${esc(item.title)}</strong><br><span class="muted small">${esc(item.category)}</span>`)}${td('Valor', `<strong>${money(item.amount)}</strong>`)}${td('Situação', dueBadge(item))}${td('Ações', item.kind === 'entry' ? `<div class="row-actions"><button class="btn" onclick="setFinanceEntryStatus('${item.id}','paid')">Baixar como pago</button>${tab === 'receivable' ? `<button class="btn" onclick="correctReceivableAmount('${item.id}', ${Number(item.amount || 0)}, ${Number(item.appointmentPaidAmount || 0)})">Editar valor / baixar corrigido</button>` : ''}</div>` : item.kind === 'refund' ? `<button class="btn" onclick="financeTab('refunds')">Abrir reembolsos</button>` : (item.kind === 'manual' || item.kind === 'balance') && hasAnyRoleUi(['administrador_geral', 'recepcao']) ? `<div class="row-actions"><button class="btn" onclick="editAppointmentPrice('${esc(item.id)}', ${Number(item.appointmentPrice ?? item.amount ?? 0)}, ${Number(item.appointmentPaidAmount || 0)})">Editar valor</button><button class="btn" onclick="adminTab('clients')">Abrir cliente</button></div>` : '<span class="muted">Aguardando pagamento</span>')}</tr>`);
  const periodSelect = `<label class="finance-period">Período<select id="financePeriod" onchange="applyFinancePeriod()">${[30,90,180,365].map(d => `<option value="${d}" ${Number(adminState.financePeriod)===d?'selected':''}>Últimos ${d} dias</option>`).join('')}</select></label>`;
  const saiuMes = Math.round(100 * ((report.dre.refunds || 0) + (report.dre.expenses || 0))) / 100;
  const dueRel = (dateKey) => {
    const key = String(dateKey || '').slice(0,10);
    const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const toUtc = (k) => { const [y,m,d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); };
    const diff = Math.round((toUtc(key) - toUtc(todayKey)) / 86400e3);
    if (!key || Number.isNaN(diff)) return '';
    if (diff < 0) return diff === -1 ? 'venceu ontem' : `venceu há ${-diff} dias`;
    if (diff === 0) return 'hoje'; if (diff === 1) return 'amanhã';
    return `em ${diff} dias`;
  };
  const upcomingDue = [
    ...(report.receivable.items || []).map(i => ({ ...i, dir: 'in', tab: 'receivable' })),
    ...(report.payable.items || []).map(i => ({ ...i, dir: 'out', tab: 'payable' })),
  ].sort((a,b) => String(a.dueDate).localeCompare(String(b.dueDate))).slice(0, 6);
  const finStrip = (items) => `<div class="fin-strip">${items.map(([label, value, hint, cls]) => `<div class="fin-strip-item ${cls || ''}"><span>${label}</span><strong>${value}</strong>${hint ? `<small>${hint}</small>` : ''}</div>`).join('')}</div>`;
  let content = '';
  if (tab === 'summary') {
    const alerts = [];
    if (report.payable.overdue > 0) alerts.push(`<button type="button" class="fin-alert out" onclick="financeTab('payable')"><strong>${money(report.payable.overdue)} vencido a pagar</strong><span>Ver contas a pagar →</span></button>`);
    if (report.receivable.overdue > 0) alerts.push(`<button type="button" class="fin-alert in" onclick="financeTab('receivable')"><strong>${money(report.receivable.overdue)} vencido a receber</strong><span>Ver contas a receber →</span></button>`);
    if (refundsTotal > 0) alerts.push(`<button type="button" class="fin-alert out" onclick="financeTab('refunds')"><strong>${money(refundsTotal)} em reembolsos pendentes</strong><span>Registrar / executar →</span></button>`);
    content = `${head('Resumo do mês', 'Como está o dinheiro da clínica. Toque em um valor para ver a lista dele.', '<button type="button" class="btn primary" onclick="openFinanceEntry()">+ Adicionar despesa</button>')}
    ${alerts.length ? `<div class="fin-alerts" role="alert">${alerts.join('')}</div>` : ''}
    <section class="fin-balance card">
      <div class="fin-balance-main">
        <span class="fin-balance-label">Saldo realizado</span>
        <strong class="fin-balance-value ${report.balance < 0 ? 'neg' : ''}">${money(report.balance ?? 0)}</strong>
        <small>Tudo que já entrou, menos o que já saiu e os reembolsos feitos.</small>
      </div>
      <dl class="fin-balance-month">
        <div><dt>Entrou neste mês</dt><dd class="pos">+ ${money(report.dre.revenue)}</dd></div>
        <div><dt>Saiu neste mês</dt><dd class="neg">− ${money(saiuMes)}</dd></div>
        <div class="fin-balance-result"><dt>Resultado do mês</dt><dd class="${report.dre.result < 0 ? 'neg' : 'pos'}">${report.dre.result > 0 ? '+ ' : ''}${money(report.dre.result)}</dd></div>
      </dl>
    </section>
    <div class="fin-duo">
      <button type="button" class="fin-duo-card in" onclick="financeTab('receivable')">
        <span class="fin-duo-label">A receber</span>
        <strong>${money(report.receivable.total)}</strong>
        <small>${report.receivable.count} item(ns)${report.receivable.overdue ? ` · <b class="neg">${money(report.receivable.overdue)} vencido</b>` : report.receivable.due7 ? ` · ${money(report.receivable.due7)} em até 7 dias` : ''}</small>
        <span class="fin-duo-go">Ver lista →</span>
      </button>
      <button type="button" class="fin-duo-card out" onclick="financeTab('payable')">
        <span class="fin-duo-label">A pagar</span>
        <strong>${money(report.payable.total)}</strong>
        <small>${report.payable.count} item(ns)${report.payable.overdue ? ` · <b class="neg">${money(report.payable.overdue)} vencido</b>` : report.payable.due7 ? ` · ${money(report.payable.due7)} em até 7 dias` : ''}</small>
        <span class="fin-duo-go">Ver lista →</span>
      </button>
    </div>
    <p class="fin-forecast">Se tudo que está a receber e a pagar se confirmar, o saldo fica em <strong>${money(Math.round(100 * ((report.balance ?? 0) + report.health.projectedNet)) / 100)}</strong>.</p>
    <section class="card" aria-label="Mês e vencimentos em gráfico">
      <div class="section-head"><div><h3>Este mês e o que vem</h3>
      <p class="muted small">Entrou × saiu no mês e contas a receber por vencimento.</p></div></div>
      <div class="grid two-cols owner-charts">
        <div><h4 class="chart-sub">Entrou × saiu (mês)</h4>
        ${hBarChart([
          { label: 'Entrou', value: report.dre.revenue, color: '#1f6355' },
          { label: 'Saiu', value: saiuMes, color: '#c0564b' },
        ], { format: money })}</div>
        <div><h4 class="chart-sub">A receber por vencimento</h4>
        ${hBarChart([
          { label: 'Vencido', value: report.receivable.overdue, color: '#c0564b' },
          { label: 'Próximos 7 dias', value: report.receivable.due7, color: '#d99a16' },
          { label: 'Depois', value: Math.max(0, Math.round(100 * (report.receivable.total - report.receivable.overdue - report.receivable.due7)) / 100), color: '#4f7f72' },
        ], { format: money })}</div>
      </div>
    </section>
    <div class="grid two-cols finance-panels fin-panels">
      <section class="card"><div class="section-head"><div><h3>Entrou × saiu</h3><p class="muted small">Últimos 6 meses, só valores realizados.</p></div><button class="btn" onclick="financeTab('cashflow')">Fluxo completo</button></div>${chartHtml}</section>
      <section class="card"><div class="section-head"><div><h3>Próximos vencimentos</h3><p class="muted small">O que vence primeiro, a receber e a pagar juntos.</p></div></div>
      ${upcomingDue.length ? `<ul class="fin-due-list">${upcomingDue.map(i => `<li><button type="button" class="fin-due ${i.dir} ${i.dueState === 'overdue' ? 'overdue' : ''}" onclick="financeTab('${i.tab}')">
        <span class="fin-due-sign" aria-hidden="true">${i.dir === 'in' ? '↓' : '↑'}</span>
        <span class="fin-due-main"><strong>${esc(i.title)}</strong><small>${i.dir === 'in' ? 'A receber' : 'A pagar'} · ${fmtDateOnly(i.dueDate)} · ${dueRel(i.dueDate)}</small></span>
        <strong class="fin-due-amount ${i.dir}">${i.dir === 'in' ? '+ ' : '− '}${money(i.amount)}</strong>
      </button></li>`).join('')}</ul>` : emptyState('Nada vencendo', 'Nenhuma conta a receber ou a pagar no momento.')}
      </section>
    </div>
    <section class="card fin-actions"><h3>Ações rápidas</h3><div class="fin-actions-grid">
      <button class="btn primary" onclick="openFinanceEntry()">+ Adicionar despesa</button>
      <button class="btn" onclick="financeTab('payments')">Pagamentos</button>
      <button class="btn" onclick="financeTab('plans')">Planos e créditos${s.activePlans ? ` (${s.activePlans} ativo${s.activePlans > 1 ? 's' : ''})` : ''}</button>
      <button class="btn" onclick="financeTab('expenses')">Despesas</button>
    </div></section>`;
  } else if (tab === 'payments') {
    content = `${head('Pagamentos', 'Consultas e planos pagos ou pendentes. Confirmação manual é apenas contingência e fica auditada.')}
    <div class="toolbar card ux-toolbar finance-toolbar"><label>Buscar<input id="financeQ" type="search" value="${esc(adminState.financeQ)}" placeholder="Cliente, descrição ou tipo"></label>
    <label>Status<select id="financeStatus"><option value="">Todos</option>${['paid','pending','refunded','cancelled','expired'].map(st => `<option value="${st}" ${st === adminState.financeStatus ? 'selected' : ''}>${statusLabel(st)}</option>`).join('')}<option value="review" ${adminState.financeStatus === 'review' ? 'selected' : ''}>Em revisão de reembolso</option></select></label>
    <button class="btn primary" onclick="applyFinanceFilters()">Filtrar</button></div>
    ${responsiveTable(['Cliente','Pago em','Valor','Status','Ações'], regularPayments.map(payRow), 'Nenhum pagamento encontrado', 'Ajuste a busca ou aguarde novos pagamentos.')}
    ${paginationHtml(data.pagination?.payments, 'adminPage', 'payments', 'pagamentos')}
    <details class="card finance-details"><summary>Pagamentos de teste, separados da receita</summary>
      <p class="muted small">${s.testPaymentsPaid || 0} confirmado(s) · ${s.testPaymentsPending || 0} pendente(s) · ${money(s.testPaymentsAmount || 0)} em testes.</p>
      ${responsiveTable(['Data','Descrição','Valor','Status','Ações'], testPayRows, 'Nenhum pagamento de teste nesta página', 'Histórico do teste de R$ 1,00, separado da receita. Produto desativado para clientes.')}
    </details>`;
  } else if (tab === 'receivable') {
    content = `${head('Contas a receber', 'Pagamentos pendentes, consultas manuais futuras e receitas manuais ainda não baixadas.', '<button type="button" class="btn primary" onclick="openFinanceEntry()">+ Lançamento futuro</button>')}
    ${finStrip([['Total a receber', money(report.receivable.total), `${report.receivable.count} item(ns)`], ['Vencido', money(report.receivable.overdue), 'acompanhar', report.receivable.overdue ? 'neg' : ''], ['Vence em até 7 dias', money(report.receivable.due7), 'entradas previstas']])}
    <div class="toolbar card ux-toolbar finance-toolbar"><label>Buscar<input id="financeItemQ" type="search" value="${esc(adminState.financeItemQ)}" placeholder="Paciente, descrição ou categoria"></label><button class="btn primary" onclick="applyFinanceItemFilter()">Buscar</button><button class="btn" onclick="bulkFinanceStatus('revenue')">Marcar selecionadas como recebidas</button></div>
    ${report.receivable.truncated ? `<p class="finance-alert">Mostrando os 200 vencimentos mais próximos de ${report.receivable.count} itens. Use a busca para encontrar um item específico — itens além dos 200 não aparecem nesta lista.</p>` : ''}
    ${responsiveTable(['Selecionar','Vencimento','Descrição','Valor','Situação','Ações'], itemRows(report.receivable.items), 'Nada a receber', 'Não há valores pendentes com esse filtro.')}`;
  } else if (tab === 'payable') {
    content = `${head('Contas a pagar', 'Despesas futuras/pendentes e reembolsos devidos, ordenados por vencimento.', '<button type="button" class="btn primary" onclick="openFinanceEntry()">+ Adicionar conta</button>')}
    ${finStrip([['Total a pagar', money(report.payable.total), `${report.payable.count} item(ns)`], ['Vencido', money(report.payable.overdue), 'prioridade de pagamento', report.payable.overdue ? 'neg' : ''], ['Vence em até 7 dias', money(report.payable.due7), 'prepare o caixa']])}
    <div class="toolbar card ux-toolbar finance-toolbar"><label>Buscar<input id="financeItemQ" type="search" value="${esc(adminState.financeItemQ)}" placeholder="Conta ou categoria"></label><button class="btn primary" onclick="applyFinanceItemFilter()">Buscar</button><button class="btn" onclick="bulkFinanceStatus('expense')">Marcar selecionadas como pagas</button></div>
    ${report.payable.truncated ? `<p class="finance-alert">Mostrando os 200 vencimentos mais próximos de ${report.payable.count} itens. Use a busca para encontrar um item específico — itens além dos 200 não aparecem nesta lista.</p>` : ''}
    ${responsiveTable(['Selecionar','Vencimento','Descrição','Valor','Situação','Ações'], itemRows(report.payable.items), 'Nada a pagar', 'Não há contas pendentes com esse filtro.')}`;
  } else if (tab === 'refunds') {
    content = `${head('Reembolsos', 'Cancelamentos com valor a devolver. Execute/registre um por vez; a ação fica auditada.', refundsPending.length ? `<p class="refund-total">Total pendente<br><strong>${money(refundsTotal)}</strong></p>` : '')}
    <div class="toolbar card ux-toolbar finance-toolbar"><label>Buscar<input id="refundsQ" type="search" value="${esc(adminState.refundsQ)}" placeholder="Cliente ou atendimento"></label><button class="btn primary" onclick="applyRefundsFilter()">Buscar</button></div>
    <div class="tool-result" id="refundResult" aria-live="polite"></div>
    ${responsiveTable(['Cliente','Consulta cancelada','Cancelamento','Valor a reembolsar','Status','Ações'], refundRows, 'Nenhum reembolso pendente', 'Quando um cancelamento gerar valor a devolver, ele aparece aqui.')}
    ${paginationHtml(data.pagination?.refunds, 'adminPage', 'refunds', 'reembolsos pendentes')}`;
  } else if (tab === 'plans') {
    content = `${head('Planos e créditos', 'Planos vendidos como créditos de consulta, sem mensalidade.')}
    ${finStrip([['Planos ativos', s.activePlans, 'válidos hoje'], ['Créditos em aberto', s.creditsOutstanding, 'consultas ainda não usadas']])}
    <div class="toolbar card ux-toolbar finance-toolbar"><label>Buscar<input id="plansQ" type="search" value="${esc(adminState.plansQ)}" placeholder="Cliente ou nome do plano"></label>
    <label>Status<select id="plansStatus"><option value="">Todos</option>${['active','pending','expired','cancelled','review','exhausted'].map(st => `<option value="${st}" ${st===adminState.plansStatus?'selected':''}>${statusLabel(st)}</option>`).join('')}</select></label>
    <button class="btn primary" onclick="applyPlansFilter()">Filtrar</button></div>
    ${responsiveTable(['Cliente','Plano','Status','Créditos','Validade','Valor','Ações'], planRows, 'Nenhum plano encontrado', 'Planos comprados pelos clientes aparecem aqui.')}
    ${paginationHtml(data.pagination?.userPlans, 'adminPage', 'userPlans', 'planos')}`;
  } else if (tab === 'cashflow') {
    content = `${head('Fluxo de caixa e DRE simples', 'Entradas e saídas realizadas, categorias de despesa e resultado do mês.', periodSelect)}
    ${finStrip([['Entrou no período', money(report.cashflow.inflow), `últimos ${report.periodDays || adminState.financePeriod} dias`, 'pos'], ['Saiu no período', money(report.cashflow.outflow), 'despesas pagas + reembolsos', 'neg'], ['Saldo do período', money(report.cashflow.net), report.cashflow.net >= 0 ? 'sobrou dinheiro' : 'saiu mais do que entrou', report.cashflow.net < 0 ? 'neg' : 'pos']])}
    <div class="grid two-cols finance-panels">
      <section class="card"><h3>Entradas × saídas · 6 meses</h3>${chartHtml}</section>
      <section class="card"><h3>DRE simples do mês</h3><dl class="finance-dl dre">
        <div><dt>Receita realizada (bruta)</dt><dd>${money(report.dre.revenue)}</dd></div>
        <div><dt>(−) Taxas do Mercado Pago</dt><dd>${money(report.dre.fees || 0)}</dd></div>
        <div><dt>Receita líquida</dt><dd>${money(report.dre.netRevenue ?? report.dre.revenue)}</dd></div>
        <div><dt>(−) Reembolsos/estornos executados</dt><dd>${money(report.dre.refunds)}</dd></div>
        <div><dt>(−) Despesas pagas</dt><dd>${money(report.dre.expenses)}</dd></div>
        <div class="dre-result"><dt>Resultado</dt><dd>${money(report.dre.result)}</dd></div>
        <div><dt>Margem</dt><dd>${report.dre.margin === null || report.dre.margin === undefined ? '—' : `${Number(report.dre.margin).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`}</dd></div></dl>
        <p class="muted small">DRE gerencial simples, sem impostos/contabilidade formal. Lançamentos pendentes entram em A pagar/A receber, não no resultado realizado.${report.dre.paidCount && !report.dre.feeDataCount ? ' Receita bruta sem taxas: o Mercado Pago não informou taxa nos pagamentos deste mês.' : report.dre.feeDataCount && report.dre.feeDataCount < report.dre.paidCount ? ` Taxas informadas em ${report.dre.feeDataCount} de ${report.dre.paidCount} pagamentos do mês.` : ''}</p></section>
    </div>
    <section class="card"><div class="section-head"><div><h3>Despesas por categoria</h3><p class="muted small">Valores pagos e pendentes lançados manualmente.</p></div><button class="btn" onclick="financeTab('expenses')">Gerenciar despesas</button></div>${categoriesHtml}</section>`;
  } else {
    const form = adminState.financeEntryOpen ? `<section class="card finance-entry-card"><div class="section-head"><div><h3>Nova despesa ou receita manual</h3><p class="muted small">Use somente para valores fora do Mercado Pago.</p></div><button type="button" class="btn" onclick="toggleFinanceEntry(false)">Fechar</button></div>
      <form id="financeEntryForm" class="form-grid">
        <label>Tipo<select name="type"><option value="expense" selected>Despesa</option><option value="revenue">Receita</option></select></label>
        <label>Valor (R$)<input name="amount" type="number" min="0.01" step="0.01" required inputmode="decimal" placeholder="0,00"></label>
        <label>Descrição<input name="description" required placeholder="Ex.: hospedagem, repasse, material"></label>
        <label>Categoria<input name="category" list="financeCategories" placeholder="Operação, marketing, equipe..."><datalist id="financeCategories"><option value="Hospedagem e sistemas"></option><option value="Equipe e repasses"></option><option value="Marketing"></option><option value="Impostos e taxas"></option><option value="Operação"></option><option value="Material"></option></datalist></label>
        <label>Vencimento<input name="dueDate" type="date" value="${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())}"></label>
        <label>Status<select name="status"><option value="paid">Pago / recebido</option><option value="pending">Pendente / futuro</option></select></label>
        <label>Método<select name="paymentMethod">${paymentMethodOptionsHtml()}</select></label>
        <label>Data pagamento/recebimento<input name="settledDate" type="date"></label>
        <label class="span-2">Observações<textarea name="observations" rows="2" maxlength="1000"></textarea></label>
        <div class="form-actions span-2"><button class="btn primary">Salvar lançamento</button><button type="button" class="btn" onclick="toggleFinanceEntry(false)">Cancelar</button></div>
      </form></section>` : '';
    content = `${head('Despesas e lançamentos manuais', 'Despesas da clínica e receitas fora do Mercado Pago, em uma lista separada.', '<button type="button" class="btn primary" onclick="toggleFinanceEntry(true)">+ Adicionar despesa</button>')}
    ${form}
    <div class="toolbar card ux-toolbar finance-toolbar"><label>Buscar<input id="entriesQ" type="search" value="${esc(adminState.entriesQ)}" placeholder="Descrição ou categoria"></label>
    <label>Tipo<select id="entriesType"><option value="expense" ${adminState.entriesType==='expense'?'selected':''}>Despesas</option><option value="revenue" ${adminState.entriesType==='revenue'?'selected':''}>Receitas</option><option value="" ${adminState.entriesType===''?'selected':''}>Todos</option></select></label>
    <label>Status<select id="entriesStatus"><option value="">Todos (sem cancelados)</option><option value="paid" ${adminState.entriesStatus==='paid'?'selected':''}>Pago</option><option value="pending" ${adminState.entriesStatus==='pending'?'selected':''}>Pendente</option><option value="cancelled" ${adminState.entriesStatus==='cancelled'?'selected':''}>Cancelados</option></select></label>
    <button class="btn primary" onclick="applyEntriesFilter()">Filtrar</button></div>
    <div class="row-actions"><button class="btn" onclick="bulkFinanceStatus()">Marcar selecionados como pagos/recebidos</button></div>
    ${responsiveTable(['Selecionar','Vencimento','Tipo','Descrição','Categoria','Valor','Status','Ações'], entryRows, 'Nenhum lançamento encontrado', 'Use o botão Adicionar despesa para registrar o primeiro.')}
    ${paginationHtml(data.pagination?.financeEntries, 'adminPage', 'financeEntries', 'lançamentos')}`;
  }
  return `<section class="ux-section finance-section">${tabNav}${content}</section>`;
}
const ROLE_DESCRIPTIONS_UI = {
  psicologo: 'Minha agenda, pacientes atribuídos, link, presença e anotações próprias. Exige CRP.',
  recepcao: 'Clientes/pacientes, agenda da clínica, link/lembrete, presença e lista de espera.',
  administrativo: 'Dashboard completo e financeiro AP/AR, relatórios, fluxo e DRE. Sem funcionários/clínico.',
  rh: 'Funcionários, ficha/arquivos de funcionário e notificações internas. Sem financeiro/clínico.',
  administrador_geral: 'Gestão total, configurações, marketing e auditoria. Sem anotações clínicas.',
};
function staffFormHtml(member = null) {
  const selectedRoles = member ? userRolesUi(member) : ['recepcao'];
  const isPsych = selectedRoles.includes('psicologo');
  const actorIsAdmin = hasRoleUi('administrador_geral');
  const roleOptions = ['recepcao', 'psicologo', 'administrativo', 'rh', ...(actorIsAdmin ? ['administrador_geral'] : [])];
  const availability = member?.availability || { days: [1,2,3,4,5], hours: [8,9,10,11,14,15,16,17,18] };
  const stepHead = (n, title, desc) => `<div class="wizard-step-head"><p class="eyebrow">Etapa ${n} de 4</p><h4>${title}</h4><p class="muted small">${desc}</p></div>`;
  return `<form id="staffForm" class="staff-wizard" data-staff-id="${member ? member.id : ''}" data-step="1" novalidate>
    <ol class="wizard-progress" aria-label="Etapas do cadastro">
      ${['Dados e cargo','Contato e endereço','Acesso','Revisão'].map((l,i)=>`<li data-progress="${i+1}" class="${i===0?'active':''}"><span>${i+1}</span>${l}</li>`).join('')}
    </ol>
    <section class="wizard-step form-grid" data-step-panel="1">
      ${stepHead(1,'Dados e cargo','Nome, nascimento, CPF, salário e perfis de acesso.')}
      <label class="span-2">Nome completo<input name="name" required value="${esc(member?.name || '')}" autocomplete="name" placeholder="Nome completo"></label>
      <label>Data de nascimento<input name="birthDate" type="date" value="${esc(member?.birthDate || '')}"></label>
      <label>CPF<input name="cpf" inputmode="numeric" maxlength="14" value="${esc(member?.cpf || '')}" placeholder="000.000.000-00"></label>
      <label>Salário mensal (R$)<input name="salary" type="number" min="0" step="0.01" inputmode="decimal" value="${member?.salary ?? ''}" placeholder="Ex.: 2500.00">
        <span class="muted small">Só aparece na ficha para administrador/RH. Não aparece nas listas.</span></label>
      <fieldset class="span-2"><legend>Cargo / perfis (pode marcar vários)</legend>
        <div class="check-grid">
        ${roleOptions.map(v => `<label class="check"><input type="checkbox" name="roles" value="${v}" ${selectedRoles.includes(v) ? 'checked' : ''}>
          <span><strong>${ROLE_LABELS_UI[v]}</strong><br><span class="muted small">${ROLE_DESCRIPTIONS_UI[v]}</span></span></label>`).join('')}
        </div>
        <p class="muted small">Recepcionista não precisa de CRP. CRP só é pedido se o perfil Psicóloga/o estiver marcado.</p>
      </fieldset>
    </section>
    <section class="wizard-step form-grid" data-step-panel="2" hidden>
      ${stepHead(2,'Contato e endereço','Endereço, telefone, e-mail, admissão e observações internas.')}
      ${addressFieldsHtml(member || {})}
      <label>Telefone/WhatsApp<input name="phone" value="${esc(member?.phone || '')}" autocomplete="tel" placeholder="(00) 00000-0000"></label>
      <label>E-mail<input name="email" type="email" required value="${esc(member?.email === 'bruna.pendente@psisocial.local' ? '' : (member?.email || ''))}" placeholder="pessoa@exemplo.com"></label>
      <label>Admissão / início<input name="admissionDate" type="date" value="${esc(member?.admissionDate || member?.startDate || '')}"></label>
      <label>Desligamento (se houver)<input name="terminationDate" type="date" value="${esc(member?.terminationDate || '')}"></label>
      <label class="span-2">Observações<textarea name="employeeNotes" maxlength="1000" placeholder="Somente gestão interna/RH. Não registrar conteúdo clínico aqui.">${esc(member?.employeeNotes || member?.observations || member?.notesAdmin || '')}</textarea></label>
    </section>
    <section class="wizard-step form-grid" data-step-panel="3" hidden>
      ${stepHead(3,'Acesso','Como a pessoa entra no sistema. Dados de psicóloga/o só aparecem para esse perfil.')}
      <div id="psychFields" class="span-2" ${isPsych ? '' : 'hidden'}>
        <div class="form-grid">
          <label>CRP obrigatório<input name="crp" value="${esc(member?.crp || '')}" placeholder="CRP 04/87168"></label>
          ${actorIsAdmin ? `<label>Repasse opcional (%)<input name="revenueSharePercent" type="number" min="0" max="100" step="0.1" value="${member?.revenueSharePercent ?? ''}" placeholder="Ex.: 50"></label>` : ''}
          <label class="span-2">Bio curta opcional<textarea name="bio" maxlength="600" placeholder="Somente informações reais confirmadas pela profissional.">${esc(member?.bio || '')}</textarea></label>
          <fieldset class="span-2"><legend>Atendimentos</legend><div class="check-grid">
            ${pub.services.map(s => `<label class="check"><input type="checkbox" name="specialties" value="${esc(s)}" ${!member || (member.specialties || []).includes(s) ? 'checked' : ''}> ${esc(s)}</label>`).join('')}
          </div></fieldset>
          <fieldset><legend>Dias de atendimento</legend><div class="check-grid">
            ${[[1,'Seg'],[2,'Ter'],[3,'Qua'],[4,'Qui'],[5,'Sex']].map(([v,l]) => `<label class="check"><input type="checkbox" name="days" value="${v}" ${availability.days.includes(v) ? 'checked' : ''}> ${l}</label>`).join('')}
          </div></fieldset>
          <fieldset><legend>Horários de início</legend><div class="check-grid">
            ${[8,9,10,11,14,15,16,17,18].map(h => `<label class="check"><input type="checkbox" name="hours" value="${h}" ${availability.hours.includes(h) ? 'checked' : ''}> ${h}h</label>`).join('')}
          </div></fieldset>
          <label class="check span-2"><input type="checkbox" name="bookable" ${!member || member.bookable !== false ? 'checked' : ''}> Ativa(o) para agendamento público</label>
        </div>
      </div>
      <p class="muted small span-2" id="nonPsychNote" ${isPsych ? 'hidden' : ''}>Sem perfil de psicóloga/o: nenhum CRP, atendimento ou disponibilidade é pedido.</p>
      <label>Status<select name="status" id="staffStatus">
        <option value="pending" ${!member || member.status==='pending'?'selected':''}>Pendente — aguardando criar senha pelo e-mail</option>
        <option value="active" ${member?.status==='active'?'selected':''}>Ativo — já pode entrar</option>
        <option value="inactive" ${member?.status==='inactive'?'selected':''}>Inativo — sem acesso</option>
      </select></label>
      <label class="check"><input type="checkbox" name="active" ${!member || member.active !== false ? 'checked' : ''}> <span>Funcionário ativo</span></label>
      <fieldset class="span-2 access-box"><legend>${member ? 'Acesso e senha' : 'Como o funcionário vai entrar'}</legend>
        ${member
          ? `<div class="access-summary">
              <strong>${member.hasPassword ? 'Conta com senha criada' : 'Aguardando o funcionário criar a senha'}</strong>
              <span>${member.hasPassword
                ? 'Para trocar o acesso, reenvie um link de nova senha ou, só em contingência, defina uma senha manual abaixo.'
                : 'O funcionário recebe um link seguro no e-mail cadastrado e cria a própria senha.'}</span>
              ${member.inviteStatus && member.inviteStatus !== 'none' ? `<span>Link ${member.inviteStatus === 'pending' ? 'válido até ' + fmtDate(member.inviteExpiresAt) : 'expirado'} · e-mail: ${esc(statusLabel(member.activationEmailStatus || 'none'))}</span>` : ''}
              ${actorIsAdmin ? `<span><button type="button" class="btn" id="toggleManualPasswordBtn" onclick="toggleManualPasswordFields()">Mostrar contingência manual</button></span>` : '<span>Senha somente por link de e-mail neste perfil.</span>'}
            </div>`
          : `<div class="access-options" role="radiogroup" aria-label="Forma de acesso">
              <label class="access-option"><input type="radio" name="accessMode" value="email_link" checked>
                <span><strong>Enviar link por e-mail</strong><small>Recomendado. O funcionário recebe o link e cria a própria senha.</small></span></label>
              ${actorIsAdmin ? `<label class="access-option"><input type="radio" name="accessMode" value="manual">
                <span><strong>Senha manual</strong><small>Somente contingência do administrador geral.</small></span></label>` : ''}
            </div>
            <p class="muted small" id="accessModeHint">Ao salvar, enviaremos um link seguro para o e-mail informado. Ele vale por 7 dias e só pode ser usado uma vez.</p>`}
        <div id="manualPasswordFields" class="form-grid" hidden aria-hidden="true" style="display:none">
          <label>${member ? 'Nova senha manual (opcional)' : 'Senha inicial manual'}<span class="password-row"><input name="password" id="staffPassword" type="password" minlength="10" autocomplete="new-password" placeholder="Mín. 10 caracteres, letra e número" disabled><button type="button" class="btn" onclick="toggleStaffPassword()">Mostrar</button></span></label>
          <label>Confirmar senha<input name="confirmPassword" id="staffPasswordConfirm" type="password" minlength="10" autocomplete="new-password" disabled></label>
          <div class="form-actions span-2">
            <button type="button" class="btn" onclick="generateStaffPassword()">Gerar senha forte</button>
            <button type="button" class="btn" onclick="copyStaffPassword()">Copiar senha</button>
            <label class="check"><input type="checkbox" name="mustChangePassword" checked> Obrigar troca no primeiro acesso</label>
          </div>
        </div>
      </fieldset>
    </section>
    <section class="wizard-step" data-step-panel="4" hidden>
      ${stepHead(4,'Revisão', member ? 'Confira e salve as alterações.' : 'Confira antes de cadastrar e enviar o link de acesso.')}
      <dl class="staff-detail-grid wizard-review" id="staffReview"></dl>
    </section>
    <p class="error" id="staffError" role="alert"></p>
    <div class="wizard-actions">
      <button type="button" class="btn" onclick="cancelEditStaff()">Cancelar</button>
      <span class="wizard-actions-main">
        <button type="button" class="btn" id="staffBackBtn" hidden>← Voltar</button>
        <button type="button" class="btn primary" id="staffNextBtn">Continuar →</button>
        <button class="btn primary" id="staffSubmitBtn" hidden>${member ? 'Salvar alterações' : 'Cadastrar e enviar link'}</button>
      </span>
    </div>
  </form>`;
}
window.toggleStaffDetails = (id, btn) => {
  const box = document.getElementById('staffDetails-' + id);
  if (!box) return;
  const open = box.hidden;
  box.hidden = !open;
  if (btn) { btn.setAttribute('aria-expanded', String(open)); btn.textContent = open ? 'Fechar' : 'Detalhes'; }
};
async function adminTeam(data) {
  const isAdmin = hasRoleUi('administrador_geral');
  const canManageStaff = hasAnyRoleUi(['administrador_geral', 'rh']);
  let staff = data.staff || [];
  let staffPagination = null;
  let editingFromServer = null;
  let roleMatrix = data.roleMatrix || null;
  if (canManageStaff) {
    const params = new URLSearchParams({ page: String(adminState.teamPage || 1), limit: '25' });
    if (adminState.teamQ) params.set('q', adminState.teamQ);
    if (adminState.teamRole) params.set('role', adminState.teamRole);
    if (adminState.teamStatus) params.set('status', adminState.teamStatus);
    if (adminState.editingStaffId) params.set('editingId', adminState.editingStaffId);
    const out = await api(`/api/admin/staff?${params}`);
    staff = out.staff;
    staffPagination = out.pagination;
    editingFromServer = out.editingStaff || null;
    roleMatrix = out.roleMatrix || roleMatrix;
  }
  const editing = editingFromServer || staff.find(u => u.id === adminState.editingStaffId) || (data.staff || []).find(u => u.id === adminState.editingStaffId);
  let rhNotifications = { sent: [], employees: staff };
  if (canManageStaff) { try { rhNotifications = await api('/api/rh/notifications'); } catch (_) {} }
  const initials = name => String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
  const staffCards = staff.map(u => {
    const roleBadges = userRolesUi(u).map(r => badge(ROLE_LABELS_UI[r] || r)).join(' ');
    const actions = canManageStaff ? `<div class="row-actions staff-actions">
      ${(!isAdmin && (hasRoleUi('administrador_geral', u) || u.id === me.id)) ? '<span class="muted small">Sem permissão neste cadastro</span>' : `
      <button class="btn" onclick="editStaff('${u.id}')">Ficha / editar</button>
      <button class="btn" data-employee-files="${esc(u.id)}" data-employee-name="${esc(u.name || 'Funcionário')}">Arquivos</button>
      ${u.status !== 'inactive' ? `<button class="btn primary" onclick="regenerateInvite('${u.id}')">${u.hasPassword ? 'Enviar link de nova senha' : 'Reenviar link por e-mail'}</button>` : ''}
      ${isAdmin ? `<button class="btn" onclick="resetStaffPassword('${u.id}')">Senha manual</button>` : ''}
      ${u.id !== me.id ? `<button class="btn ${u.status === 'inactive' ? '' : 'danger-outline'}" onclick="toggleStaffStatus('${u.id}', '${u.status === 'inactive' ? 'active' : 'inactive'}')">${u.status === 'inactive' ? 'Reativar' : 'Desativar'}</button>
      ${isAdmin ? `<button class="btn danger" data-delete-staff="${esc(u.id)}" data-staff-name="${esc(u.name || 'Funcionário')}">Excluir definitivo</button>` : ''}` : '<span class="muted small">Sua conta</span>'}`}
    </div>` : '<span class="muted">Somente leitura</span>';
    return `<article class="staff-card">
    <div class="staff-card-head">
      <span class="staff-avatar" aria-hidden="true">${esc(initials(u.name))}</span>
      <div class="staff-card-main">
        <strong>${esc(u.name)}</strong>
        <span class="muted small staff-email">${esc(u.email)}${u.crp ? ' · ' + esc(u.crp) : ''}</span>
        <span class="staff-badges">${roleBadges}</span>
      </div>
      <div class="staff-card-side">
        ${badge(statusLabel(u.status || 'active'), u.status || 'active')}
        <button type="button" class="btn staff-details-btn" aria-expanded="false" aria-controls="staffDetails-${u.id}" onclick="toggleStaffDetails('${u.id}', this)">Detalhes</button>
      </div>
    </div>
    <div class="staff-details" id="staffDetails-${u.id}" hidden>
      <dl class="staff-detail-grid">
        <div><dt>Permissões</dt><dd>${esc((u.permissions || []).join(' · ') || '—')}</dd></div>
        <div><dt>Telefone</dt><dd>${esc(u.phone || '—')}</dd></div>
        <div><dt>Ficha</dt><dd>${u.cpfMasked ? 'CPF ' + esc(u.cpfMasked) + ' · ' : ''}${u.age != null ? u.age + ' ano(s) · ' : ''}Admissão: ${fmtDateOnly(u.admissionDate || u.startDate)}${u.terminationDate ? ' · Desligamento: ' + fmtDateOnly(u.terminationDate) : ''} · ${u.active === false ? 'Inativo' : 'Ativo'}</dd></div>
        <div><dt>Último acesso</dt><dd>${u.lastLoginAt ? fmtDate(u.lastLoginAt) : 'Nunca acessou'}</dd></div>
        ${u.address ? `<div><dt>Endereço</dt><dd>${esc(u.address)}</dd></div>` : ''}
        ${u.salary != null ? `<div><dt>Salário mensal</dt><dd>${money(u.salary)}</dd></div>` : ''}
        ${u.employeeNotes ? `<div><dt>Observações</dt><dd>${esc(u.employeeNotes)}</dd></div>` : ''}
        ${!u.hasPassword && u.status !== 'inactive' ? '<div><dt>Ativação</dt><dd>Aguardando criar senha pelo e-mail</dd></div>' : ''}
        ${u.inviteStatus && u.inviteStatus !== 'none' ? `<div><dt>Link de ativação</dt><dd>${u.inviteStatus === 'pending' ? 'Válido até ' + fmtDate(u.inviteExpiresAt) : 'Expirado'} · e-mail ${esc(statusLabel(u.activationEmailStatus || 'none'))}</dd></div>` : ''}
        ${u.activationEmailError ? `<div><dt>Erro no e-mail</dt><dd class="error">${esc(u.activationEmailError)}</dd></div>` : ''}
      </dl>
      ${actions}
    </div>
  </article>`;
  }).join('');
  return `<section aria-label="RH / Funcionários">
  <div id="inviteResult"></div><div id="staffResult"></div><div id="deleteStaffBox"></div>
  <div class="toolbar card compact-toolbar">
    <label class="toolbar-search">Buscar<input id="teamQ" type="search" value="${esc(adminState.teamQ)}" placeholder="Nome, e-mail ou CRP" onkeydown="if(event.key==='Enter')applyTeamFilters()"></label>
    <button class="btn" type="button" onclick="toggleFilterBox('teamFilterExtra', this)" aria-expanded="${adminState.teamRole || adminState.teamStatus ? 'true' : 'false'}">Filtrar${adminState.teamRole || adminState.teamStatus ? ' •' : ''}</button>
    <button class="btn primary" type="button" onclick="applyTeamFilters()">Buscar</button>
    <div id="teamFilterExtra" class="filter-extra" ${adminState.teamRole || adminState.teamStatus ? '' : 'hidden'}>
    <label>Perfil<select id="teamRole"><option value="">Todas</option>${Object.entries(ROLE_LABELS_UI).filter(([v])=>v!=='cliente').map(([v,l])=>`<option value="${v}" ${v===adminState.teamRole?'selected':''}>${l}</option>`).join('')}</select></label>
    <label>Status<select id="teamStatus"><option value="">Todos</option>${['active','pending','inactive'].map(s=>`<option value="${s}" ${s===adminState.teamStatus?'selected':''}>${statusLabel(s)}</option>`).join('')}</select></label>
    </div>
  </div>
  ${staffCards ? `<div class="staff-list">${staffCards}</div>` : emptyState('Nenhum funcionário encontrado', 'Use o botão Novo funcionário para cadastrar a primeira pessoa da equipe.')}
  ${paginationHtml(staffPagination, 'adminPage', 'team', 'funcionários')}
  ${canManageStaff ? (adminState.staffFormOpen ? `<section class="card form-panel" id="staffFormCard"><div class="section-head"><div><h3>${editing ? 'Editar funcionário' : 'Cadastrar novo funcionário'}</h3>
    <p class="muted small">Marque um ou vários perfis. Psicóloga/o exige CRP, atendimentos e disponibilidade. RH não cria/edita administrador geral nem a si.</p></div>
    <button type="button" class="btn" onclick="cancelEditStaff()">Fechar</button></div>
    ${staffFormHtml(editing || null)}</section>` : '') : emptyState('Acesso de leitura', 'Seu perfil não gerencia funcionários.')}
  ${canManageStaff ? `<section class="card form-panel"><div class="section-head"><div><h3>Notificação interna do RH</h3><p class="muted small">Envie para um funcionário ou para todos. Sem conteúdo clínico.</p></div>
    <button type="button" class="btn primary" onclick="document.getElementById('rhNotificationFormBox').hidden=false;this.hidden=true">+ Enviar notificação</button></div>
    <div id="rhNotificationFormBox" hidden><form id="rhNotificationForm" class="form-grid">
      <label>Destinatário<select name="recipientId"><option value="all">Todos os funcionários</option>${(rhNotifications.employees || staff).map(u=>`<option value="${u.id}">${esc(u.name)} · ${esc(u.roleLabel || roleLabelUi(u))}</option>`).join('')}</select></label>
      <label>Título<input name="title" required maxlength="160"></label>
      <label class="span-2">Mensagem<textarea name="body" required rows="3" maxlength="2000"></textarea></label>
      <p class="error small span-2" id="rhNotificationError" role="alert"></p>
      <div class="row-actions span-2"><button class="btn primary" type="submit">Enviar notificação</button><button class="btn" type="button" onclick="document.getElementById('rhNotificationFormBox').hidden=true">Cancelar</button></div>
    </form></div>
    <h4>Envios recentes</h4>
    ${(rhNotifications.broadcasts || []).length ? `<div class="notifications-list">${rhNotifications.broadcasts.slice(0,20).map(b=>`<article class="notification-item"><div><strong>${esc(b.title)}</strong><p>${esc(b.body || '')}</p><small class="muted">${fmtDate(b.createdAt)} · ${b.recipients} destinatário(s) · ${b.read} leitura(s) individuais${b.senderName ? ' · de ' + esc(b.senderName) : ''}</small></div></article>`).join('')}</div>` : ''}
    ${(rhNotifications.sent || rhNotifications.notifications || []).length ? `<div class="notifications-list">${(rhNotifications.sent || rhNotifications.notifications).slice(0,20).map(n=>`<article class="notification-item"><div><strong>${esc(n.title)}</strong><p>${esc(n.body || '')}</p><small class="muted">Para ${esc(n.recipientName || 'funcionário')} · ${fmtDate(n.createdAt)} · ${n.readAt ? 'lida' : 'não lida'}${n.senderName ? ' · de ' + esc(n.senderName) : ''}</small></div></article>`).join('')}</div>` : emptyState('Nenhuma notificação enviada','Use o botão acima para enviar a primeira.')}
  </section>` : ''}
  ${roleMatrixHtml(roleMatrix)}
  </section>`;
}
async function adminMarketing() {
  const params = new URLSearchParams({ page: String(adminState.marketingPage || 1), limit: '24' });
  if (adminState.marketingQ) params.set('q', adminState.marketingQ);
  if (adminState.marketingStatus) params.set('status', adminState.marketingStatus);
  const [m, outreach] = await Promise.all([api(`/api/admin/marketing?${params}`), api('/api/admin/company-outreach').catch(() => null)]);
  const ideas = m.ideas;
  const outreachHtml = outreach ? `<section class="card"><div class="section-head"><h3>Parcerias com empresas</h3><span class="tag">máx. ${outreach.dailyLimit}/dia</span></div><p class="muted small">Campanha individual com apresentação em PDF pelo e-mail corporativo. Envios espaçados de 5 em 5 minutos (50/dia; em 25/12 a janela vai até as 23h, nos dias úteis das 9h às 17h). Total ${outreach.total} · enviados ${outreach.byStatus.sent || 0} · na fila ${outreach.byStatus.queued || 0} · erros ${outreach.byStatus.error || 0} · incertos ${outreach.byStatus.uncertain || 0} · opt-out ${outreach.byStatus.opted_out || 0}.</p><p class="small">${Object.entries(outreach.byDate || {}).map(([d,n])=>`${esc(d.split('-').reverse().join('/'))}: ${n}`).join(' · ')}</p><details><summary>Ver empresas e status</summary><div class="table-wrap"><table><thead><tr><th>Empresa</th><th>Cidade</th><th>E-mail</th><th>Data</th><th>Status</th></tr></thead><tbody>${(outreach.rows || []).map(r=>`<tr>${td('Empresa',esc(r.company))}${td('Cidade',esc(r.city))}${td('E-mail',esc(r.email))}${td('Data',esc(String(r.scheduledDate||'').split('-').reverse().join('/')))}${td('Status',badge(statusLabel(r.status),r.status))}</tr>`).join('')}</tbody></table></div></details></section>` : '';
  return `<section aria-label="Marketing">${outreachHtml}<p class="muted small">Antes de publicar: identificar Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168; sem preço como chamariz, promoção ou promessa de resultado.</p>
  ${adminState.marketingFormOpen ? `<section class="card form-panel" id="ideaFormCard"><div class="section-head"><h3>Nova ideia</h3><button type="button" class="btn" onclick="toggleMarketingForm(false)">Fechar</button></div><form id="ideaForm" class="form-grid">
    <label>Título<input name="title" required></label>
    <label>Formato<select name="format"><option>Post</option><option>Carrossel</option><option>Reel</option><option>Stories</option><option>Google Ads</option><option>WhatsApp</option></select></label>
    <label>Tema<input name="theme"></label><label>Prioridade<input name="priority" type="number" min="1" max="9" value="3"></label>
    <label class="span-2">Roteiro<textarea name="script"></textarea></label>
    <label class="span-2">Legenda modelo<textarea name="caption"></textarea></label>
    <div class="form-actions span-2"><button class="btn primary">Adicionar ideia</button><button type="button" class="btn" onclick="toggleMarketingForm(false)">Cancelar</button></div></form></section>` : ''}
  <div class="toolbar card"><label>Buscar ideia<input id="marketingQ" value="${esc(adminState.marketingQ)}" placeholder="Título, formato ou tema"></label>
  <label>Status<select id="marketingStatusFilter"><option value="">Todos</option>${['ideia','roteiro pronto','gravado','publicado'].map(s=>`<option ${s===adminState.marketingStatus?'selected':''}>${s}</option>`).join('')}</select></label>
  <button class="btn primary" onclick="applyMarketingFilters()">Filtrar</button></div>
  <div class="grid ux-marketing-grid">${ideas.map(i => `<article class="card marketing-card"><div class="marketing-card-top"><span class="tag">${esc(i.format)}${i.theme ? ' · ' + esc(i.theme) : ''}</span>${i.favorite ? '<span class="marketing-star" aria-label="Favorita">★</span>' : ''}</div>
    <h3>${esc(i.title)}</h3><p class="muted marketing-script">${esc(i.script)}</p>
    ${i.caption ? `<details class="marketing-caption"><summary>Ver legenda modelo</summary><p class="small">${esc(i.caption)}</p></details>` : ''}
    <div class="marketing-card-actions"><label>Status<select onchange="marketingStatus('${i.id}', this.value)">${['ideia','roteiro pronto','gravado','publicado'].map(s => `<option ${s === i.status ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
    <button class="btn" onclick="marketingFav('${i.id}', ${!i.favorite})">${i.favorite ? 'Desfavoritar' : 'Favoritar'}</button></div>
  </article>`).join('') || emptyState('Nenhuma ideia encontrada', 'Ajuste os filtros ou cadastre uma nova ideia.')}</div>
  ${paginationHtml(m.pagination, 'adminPage', 'marketing', 'ideias')}
`;
}
async function adminSettings(data) {
  const params = new URLSearchParams({ emailPage: String(adminState.emailPage || 1), emailLimit: '25' });
  if (adminState.emailQ) params.set('emailQ', adminState.emailQ);
  if (adminState.emailStatus) params.set('emailStatus', adminState.emailStatus);
  const out = await api(`/api/admin/settings?${params}`);
  const s = out.settings;
  const mail = out.email || {};
  const queueRows = (out.emailQueue || []).map(m => `<tr>
    ${td('Quando', fmtDate(m.createdAt))}${td('Para', esc(m.to))}${td('Assunto', esc(m.subject))}
    ${td('Tipo', esc(m.type === 'first_session_continuity' ? 'Continuidade pós-1ª consulta' : m.type))}${td('Status', badge(statusLabel(m.status), m.status))}
    ${td('Detalhe', m.error ? esc(m.error) : (m.sentAt ? 'Enviado em ' + fmtDate(m.sentAt) : '—'))}
  </tr>`);
  return `<section class="ux-section settings-section">
  <nav class="ux-subnav" aria-label="Grupos de configurações">
    <a href="#cfg-clinica">Clínica</a><a href="#cfg-email">E-mail automático</a><a href="#cfg-regras">Regras vigentes</a>
    <a href="#cfg-perfis">Perfis e permissões</a><a href="#cfg-ferramentas">Ferramentas</a><a href="#cfg-fila">Fila de e-mails</a>
  </nav>
  <h3 class="ux-group-title" id="cfg-clinica">Clínica e e-mail</h3>
  <div id="cfg-perfis">${roleMatrixHtml(out.roleMatrix || data.roleMatrix)}</div>
  <div class="grid settings-grid">
    <section class="card"><div class="section-head"><div><h3>Operação da clínica</h3>
      <p class="muted small">Novos agendamentos: <strong>${s.acceptNewBookings !== false ? 'aceitando' : 'pausados'}</strong> · Suporte: ${esc(s.supportEmail || 'administrativo@psisocialonline.com.br')}</p></div>
      ${adminState.settingsFormOpen ? '' : '<button type="button" class="btn primary" onclick="toggleSettingsForm(true)">Editar operação</button>'}</div>
      ${adminState.settingsFormOpen ? `<form id="settingsForm" class="form-grid">
      <label class="check span-2"><input type="checkbox" name="acceptNewBookings" ${s.acceptNewBookings !== false ? 'checked' : ''}> Aceitar novos agendamentos</label>
      <label>E-mail de suporte / avisos internos<input name="supportEmail" type="email" value="administrativo@psisocialonline.com.br" readonly></label>
      <label>WhatsApp oficial<input name="supportWhatsapp" value="${esc(s.supportWhatsapp || '')}" placeholder="Somente quando definido"></label>
      <label class="span-2">Janela do link da sessão<input name="sessionLinkWindow" value="${esc(s.sessionLinkWindow || '24h a 2h antes')}"></label>
      <p class="muted small span-2">Trava de pré-marcação: 10 minutos. Sessões de 50 minutos, em dias úteis, das 8h às 19h, horário de Brasília.</p>
      <div class="form-actions span-2"><button class="btn primary">Salvar configurações</button><button type="button" class="btn" onclick="toggleSettingsForm(false)">Cancelar</button></div>
    </form>` : ''}</section>
    <section class="card" id="cfg-email"><h3>E-mail automático</h3>
      <p><strong>Status:</strong> ${mail.configured ? badge('Configurado','active') : badge('Aguardando senha de app','pending')}</p>
      <p class="muted small">Remetente público: administrativo@psisocialonline.com.br · Respostas para: administrativo@psisocialonline.com.br · Transporte: ${esc(mail.from || 'administrativopsisocial@gmail.com')} · Servidor ${esc(mail.host || 'smtp.gmail.com')}:${esc(mail.port || 587)}. A senha fica criptografada e nunca é exibida.</p>
      ${adminState.emailFormOpen ? '' : '<p><button type="button" class="btn primary" onclick="toggleEmailForm(true)">Configurar e-mail</button></p>'}
      ${adminState.emailFormOpen ? `<form id="emailConfigForm" class="form-grid">
        <label>Nome do remetente<input name="fromName" value="${esc(mail.fromName || 'PSI Social')}"></label>
        <label>Remetente SMTP<input name="from" type="email" required value="${esc(mail.from || mail.user || 'administrativopsisocial@gmail.com')}"><span class="muted small">Respostas sempre para administrativo@psisocialonline.com.br.</span></label>
        <label>Usuário SMTP<input name="user" type="email" required value="${esc(mail.user || 'administrativopsisocial@gmail.com')}"><span class="muted small">Ao usar smtp.hostinger.com, usuário/remetente mudam para administrativo@psisocialonline.com.br. Gmail fica só como transporte reserva interno.</span></label>
        <label>Avisos internos para<input name="adminNotificationEmail" type="email" value="administrativo@psisocialonline.com.br" readonly><span class="muted small">Fixo no e-mail da clínica; não vai para e-mail pessoal.</span></label>
        <label>Servidor SMTP<input name="host" required value="${esc(mail.host || 'smtp.gmail.com')}" oninput="syncEmailSmtpIdentity(this)"></label>
        <label>Porta<input name="port" type="number" min="1" max="65535" required value="${esc(mail.port || 587)}"></label>
        <label class="check"><input type="checkbox" name="secure" ${mail.secure ? 'checked' : ''}> Conexão segura direta (SSL; SMTP na porta 587 fica desmarcado)</label>
        <label>Senha SMTP<input name="password" type="password" autocomplete="new-password" placeholder="${mail.passwordConfigured ? 'Senha configurada — deixe em branco para manter' : 'Cole a senha de app aqui'}"></label>
        <p class="muted small span-2">${mail.passwordConfigured
          ? (mail.passwordSource === 'env'
            ? 'Senha configurada pela hospedagem (SMTP_PASSWORD). Ao salvar uma senha nova aqui, ela passa a valer e troca o transporte.'
            : 'Senha configurada e guardada criptografada. Deixe o campo em branco para manter, ou cole uma nova para trocar o transporte.')
          : 'Ainda sem senha: o sistema funciona e os e-mails ficam pendentes na fila até você salvar a senha SMTP.'}</p>
        <div class="form-actions span-2">
          <button class="btn primary" type="submit">Salvar configuração</button>
          <button class="btn" type="button" onclick="saveEmailConfig(true)">Salvar e enviar teste</button>
          <button class="btn" type="button" onclick="toggleEmailForm(false)">Cancelar</button>
        </div>
      </form>` : ''}
      <div class="form-actions">
        <label>Destinatário do teste<select id="emailTestRecipient">
          <option value="administrativo@psisocialonline.com.br">Clínica — administrativo@psisocialonline.com.br</option>
          <option value="willianaugusto1301@gmail.com" selected>Willian — willianaugusto1301@gmail.com</option>
        </select></label>
        <button class="btn" onclick="sendEmailTest()">Enviar e-mail de teste formatado</button>
        <button class="btn" onclick="retryPendingEmails()">Reenviar pendentes</button>
        ${mail.storedPasswordConfigured ? '<button class="btn danger" onclick="removeEmailPassword()">Remover senha salva</button>' : ''}
        <button class="btn" onclick="adminTab('settings')">Atualizar fila</button>
      </div>
      <p class="muted small">Envios: boas-vindas, reserva, pagamento confirmado, plano ativado, cancelamento/remarcação, link da sessão, continuidade após a primeira consulta (30 min depois, sem cupom/desconto) e avisos internos. Senhas e anotações clínicas nunca são enviadas por e-mail.</p>
      <p class="small" id="emailTestResult" role="status"></p>
    </section>
    <section class="card" id="cfg-regras"><h3>Regras vigentes</h3>
      <p><strong>Quem atende:</strong> Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168.</p>
      <p><strong>Atendimentos:</strong> terapia, ansiedade, depressão e infantil. Somente online, sem terapia de casal.</p>
      <p><strong>Valores:</strong> primeira ${money(out.prices.first)}; demais ${money(out.prices.follow)} (${money(out.prices.deposit)} + ${money(out.prices.deposit)}).</p>
      <p><strong>Planos:</strong> ${out.plans.map(p => `${esc(p.name)} ${p.credits}/${money(p.price)}`).join(' · ')}.</p>
      <p><strong>Banco:</strong> ${esc(out.store)} · <strong>Mercado Pago:</strong> ${out.mercadoPagoConfigured ? 'configurado' : 'aguardando token'}.</p>
      <p class="muted small">Preços e regras comerciais não são alterados nesta tela para evitar mudança acidental.</p>
    </section>
    <section class="card admin-tool-card" id="cfg-ferramentas"><h3>Lembretes de consultas</h3>
      <p class="muted small">Executa agora a verificação de lembretes devidos das próximas consultas e do e-mail de continuidade (30 min após a primeira consulta com presença, só se ainda não houver próxima agendada), sem esperar a rotina automática. Use depois de corrigir o e-mail ou quando quiser conferir na hora.</p>
      <div class="form-actions">
        <button type="button" class="btn primary" data-admin-action="reminders-run">Executar lembretes agora</button>
      </div>
      <div class="tool-result" id="remindersResult" aria-live="polite"></div>
    </section>
    <section class="card admin-tool-card"><h3>Backup / exportação</h3>
      <p class="muted small">Exportação administrativa para guarda/conferência: <strong>sem prontuário/anotações clínicas, sem arquivos e sem senhas</strong>. Ela <strong>não restaura o sistema sozinha</strong> — para backup completo do banco, use o hPanel/MySQL da hospedagem. O arquivo é confidencial: guarde em local seguro e não compartilhe. Faça a exportação antes de limpezas ou mudanças grandes.</p>
      <div class="form-actions backup-actions">
        <button type="button" class="btn primary" data-admin-action="backup-json">Baixar backup JSON</button>
        <button type="button" class="btn" data-admin-action="backup-csv">Exportar CSV</button>
      </div>
      <p class="muted small">Se o download der erro, o recurso pode ainda não estar ativado neste ambiente — nenhum dado é alterado ao tentar baixar.</p>
    </section>

    <section class="card admin-tool-card" id="cfg-boleto-teste"><h3>Teste de boleto Mercado Pago (temporário)</h3>
      ${out.boletoTest?.enabled ? `
      <p class="muted small">Emite um boleto <strong>real de ${money(out.boletoTest.amount)}</strong>, com vencimento em 7 dias, e envia o PDF oficial anexado ao e-mail informado. Os dados do pagador são usados só nesta emissão e <strong>não ficam salvos</strong> no sistema. Não libera consulta, plano ou créditos.</p>
      <form id="boletoTestForm" class="form-grid" autocomplete="off">
        <label>E-mail de destino do PDF<input name="recipientEmail" type="email" required autocomplete="off" placeholder="Quem recebe o PDF"></label>
        <label>E-mail do pagador<input name="payerEmail" type="email" required autocomplete="off" placeholder="Diferente do destino"></label>
        <label>Nome do pagador<input name="payerFirstName" required autocomplete="off"></label>
        <label>Sobrenome do pagador<input name="payerLastName" required autocomplete="off"></label>
        <label>CPF do pagador<input name="cpf" required inputmode="numeric" autocomplete="off" placeholder="Somente números"></label>
        <label>CEP<input name="zipCode" required inputmode="numeric" autocomplete="off" placeholder="8 dígitos"></label>
        <label>Rua<input name="streetName" required autocomplete="off"></label>
        <label>Número<input name="streetNumber" required autocomplete="off"></label>
        <label>Bairro<input name="neighborhood" required autocomplete="off"></label>
        <label>Cidade<input name="city" required autocomplete="off"></label>
        <label>UF<input name="federalUnit" required maxlength="2" autocomplete="off" placeholder="MG"></label>
        <label class="span-2">Confirmação — digite ${esc(out.boletoTest.confirmationPhrase)}<input name="confirmation" required autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="${esc(out.boletoTest.confirmationPhrase)}"></label>
        <div class="form-actions span-2"><button type="submit" class="btn primary">Emitir boleto de teste e enviar PDF</button></div>
      </form>
      <div class="tool-result" id="boletoTestResult" aria-live="polite"></div>`
      : '<p class="muted small">Ferramenta desligada. Para validar a emissão, ative <strong>BOLETO_TEST_ENABLED=true</strong> nas variáveis da hospedagem e reinicie a aplicação; depois do teste, volte para <strong>false</strong> (ou remova) e reinicie de novo.</p>'}
    </section>
    <section class="card admin-tool-card danger-box"><h3>Limpeza de dados de teste</h3>
      <p class="muted small">Remove somente dados marcados como teste e não pagos. Pagamentos de teste já pagos ficam preservados no histórico financeiro, separados da receita. Primeiro baixe o backup, veja a prévia, confira os números e só então confirme digitando <strong>LIMPAR TESTES</strong>.</p>
      <div class="form-actions">
        <button type="button" class="btn" data-admin-action="test-preview">Ver prévia da limpeza</button>
      </div>
      <div class="tool-result" id="testCleanupResult" aria-live="polite"></div>
      <label id="testCleanupConfirmWrap" hidden>Confirmação — digite LIMPAR TESTES
        <input id="testCleanupConfirm" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="LIMPAR TESTES">
      </label>
      <div class="form-actions">
        <button type="button" class="btn danger" id="testCleanupExecute" data-admin-action="test-cleanup" disabled>Executar limpeza de testes</button>
      </div>
      <p class="muted small">O botão só libera depois da prévia e da confirmação digitada. A limpeza é definitiva e fica auditada.</p>
    </section>
  </div>
  <section id="cfg-fila"><h3>Fila/histórico de e-mails</h3>
    <p class="muted small">Mostra somente destinatário, assunto, tipo e status. O conteúdo do e-mail não fica guardado aqui. E-mail vencido (lembrete/link/reserva fora do prazo) não é reenviado atrasado. Lista paginada (25 por página).</p>
    <div class="toolbar card ux-toolbar">
      <label>Buscar e-mail<input id="emailQ" type="search" value="${esc(adminState.emailQ)}" placeholder="Destinatário, assunto ou tipo"></label>
      <label>Status<select id="emailStatusFilter"><option value="">Todos</option>${['sent','sent_test','pending','error','expired','not_sent'].map(st => `<option value="${st}" ${st === adminState.emailStatus ? 'selected' : ''}>${statusLabel(st)}</option>`).join('')}</select></label>
      <button class="btn primary" onclick="applyEmailFilters()">Filtrar</button>
    </div>
    ${responsiveTable(['Quando','Para','Assunto','Tipo','Status','Detalhe'], queueRows, 'Nenhum e-mail registrado', 'Envios automáticos e testes aparecem nesta fila.')}
    ${paginationHtml(out.emailQueuePagination, 'adminPage', 'email', 'e-mails')}
  </section></section>`;
}
window.syncEmailSmtpIdentity = (hostInput) => {
  const form = hostInput?.form || document.getElementById('emailConfigForm');
  if (!form) return;
  const host = String(form.querySelector('[name="host"]')?.value || '').trim().toLowerCase();
  const identity = host === 'smtp.hostinger.com'
    ? 'administrativo@psisocialonline.com.br'
    : (host === 'smtp.gmail.com' ? 'administrativopsisocial@gmail.com' : '');
  if (!identity) return;
  const user = form.querySelector('[name="user"]');
  const from = form.querySelector('[name="from"]');
  const known = ['administrativo@psisocialonline.com.br', 'administrativopsisocial@gmail.com'];
  if (user && (!user.value || known.includes(user.value.trim().toLowerCase()))) user.value = identity;
  if (from && (!from.value || known.includes(from.value.trim().toLowerCase()))) from.value = identity;
};
function emailConfigPayload() {
  const form = document.getElementById('emailConfigForm');
  window.syncEmailSmtpIdentity(form?.querySelector('[name="host"]'));
  const data = Object.fromEntries(new FormData(form).entries());
  data.port = Number(data.port || 587);
  data.secure = Boolean(form.querySelector('[name="secure"]')?.checked);
  if (!String(data.password || '').trim()) delete data.password;
  return data;
}
window.saveEmailConfig = async (sendTest = false) => {
  const el = document.getElementById('emailTestResult');
  try {
    const out = await api('/api/admin/email/config', { method: 'PUT', body: JSON.stringify(emailConfigPayload()) });
    toast(out.message);
    if (el) el.textContent = out.message + (out.retry?.attempted ? ` Pendentes reenviados: ${out.retry.sent}/${out.retry.attempted}.` : '');
    adminState.emailFormOpen = false;
    if (sendTest) await window.sendEmailTest(false);
    setTimeout(() => adminDashboard('settings'), 1200);
  } catch (e) { toast(e.message); if (el) el.textContent = e.message; }
};
window.removeEmailPassword = async () => {
  if (!await confirmModal('Remover a senha de app salva no sistema? Os e-mails voltarão a ficar pendentes.')) return;
  const el = document.getElementById('emailTestResult');
  try {
    const out = await api('/api/admin/email/password', { method: 'DELETE' });
    toast(out.message); if (el) el.textContent = out.message;
    setTimeout(() => adminDashboard('settings'), 900);
  } catch (e) { toast(e.message); if (el) el.textContent = e.message; }
};
window.retryPendingEmails = async () => {
  const el = document.getElementById('emailTestResult');
  try {
    const out = await api('/api/admin/email/retry', { method: 'POST', body: JSON.stringify({}) });
    toast(out.message); if (el) el.textContent = out.message;
    setTimeout(() => adminDashboard('settings'), 900);
  } catch (e) { toast(e.message); if (el) el.textContent = e.message; }
};
window.sendEmailTest = async (refresh = true) => {
  const el = document.getElementById('emailTestResult');
  try {
    const to = document.getElementById('emailTestRecipient')?.value || 'willianaugusto1301@gmail.com';
    const out = await api('/api/admin/email/test', { method: 'POST', body: JSON.stringify({ to }) });
    toast(out.message);
    if (el) el.textContent = `${out.message} Remetente: ${out.record?.from || 'administrativo@psisocialonline.com.br'}. Status: ${statusLabel(out.record?.status || 'pendente')}.`;
    if (refresh) setTimeout(() => adminDashboard('settings'), 900);
  } catch (e) { toast(e.message); if (el) el.textContent = e.message; }
};
function adminAudit(data) {
  const list = data.auditLog || []; // busca/paginação no servidor
  const rows = list.map(a => `<tr>${td('Quando', fmtDate(a.createdAt))}${td('Quem', esc(String(a.actorRole || 'Sistema').split('+').map(r => ROLE_LABELS_UI[r] || r).join(' + ')))}${td('Ação', esc(String(a.action || '').replace(/_/g, ' ')))}${td('Detalhe', esc(a.detail || '—'))}</tr>`);
  return `<section aria-label="Auditoria">
  <div class="toolbar card compact-toolbar"><label class="toolbar-search">Buscar<input id="auditQ" type="search" value="${esc(adminState.auditQ)}" placeholder="Ação ou detalhe" onkeydown="if(event.key==='Enter')applyAuditFilter()"></label>
  <button class="btn primary" type="button" onclick="applyAuditFilter()">Buscar</button></div>
  ${responsiveTable(['Quando','Quem','Ação','Detalhe'], rows, 'Nenhum registro encontrado', 'Ações importantes do sistema aparecem aqui.')}
  ${paginationHtml(data.pagination?.audit, 'adminPage', 'audit', 'registros')}</section>`;
}
function showInviteResult(out, title = 'Link enviado por e-mail') {
  const el = document.getElementById('inviteResult');
  if (!el || !out.invite) return;
  const sent = ['sent','sent_test'].includes(out.invite.emailStatus || out.emailStatus);
  const pending = (out.invite.emailStatus || out.emailStatus) === 'pending';
  el.innerHTML = `<section class="card invite-result" role="status">
    <p class="eyebrow">${sent ? 'E-mail enviado' : pending ? 'E-mail pendente' : 'Atenção ao e-mail'}</p>
    <h3>${esc(title)}</h3>
    <p>${esc(out.message || '')}</p>
    <p class="muted">Link pessoal válido até ${fmtDate(out.invite.expiresAt)}. Por segurança, o link não é exibido aqui; se a pessoa não receber, confira o e-mail cadastrado e clique em <strong>Reenviar link por e-mail</strong>.</p>
  </section>`;
  
}
function bindAdminForms() {
  const clientEditForm = document.getElementById('clientEditForm');
  if (clientEditForm) clientEditForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(clientEditForm);
    const payload = {
      name: String(fd.get('name') || '').trim(),
      phone: String(fd.get('phone') || '').trim(),
      cpf: String(fd.get('cpf') || '').trim(),
      active: fd.get('active') === 'on',
      ...(fd.has('email') ? { email: String(fd.get('email') || '').trim() } : {}),
    };
    const errorEl = document.getElementById('clientEditError');
    const submitBtn = clientEditForm.querySelector('button[type="submit"]');
    if (!payload.name) { if (errorEl) errorEl.textContent = 'Informe o nome completo do cliente.'; return; }
    if (submitBtn) submitBtn.disabled = true;
    try {
      const clientId = clientEditForm.dataset.clientId;
      const out = await api(`/api/admin/clients/${encodeURIComponent(clientId)}`,
        { method: 'PATCH', body: JSON.stringify(payload) });
      adminState.clientEditOpen = false;
      toast(out.message || 'Dados atualizados.');
      // Ficha reabre já com os dados novos (sem detalhe velho em cache).
      adminState.expandedClientId = clientId;
      try { adminState.clientDetail = await api(`/api/admin/clients/${encodeURIComponent(clientId)}`); }
      catch (_) { adminState.clientDetail = null; }
      await adminDashboard('clients');
    } catch (err) {
      if (submitBtn) submitBtn.disabled = false;
      if (errorEl) errorEl.textContent = err.message;
      toast(err.message);
    }
  });
  const emailConfigForm = document.getElementById('emailConfigForm');
  if (emailConfigForm) emailConfigForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    await window.saveEmailConfig(false);
  });
  const ideaForm = document.getElementById('ideaForm');
  if (ideaForm) ideaForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/admin/marketing', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(ideaForm).entries())) });
    toast('Ideia adicionada.'); adminState.marketingFormOpen = false; adminDashboard('marketing');
  });
  const financeForm = document.getElementById('financeEntryForm');
  if (financeForm) financeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = financeForm.querySelector('button[type="submit"], .form-actions .btn.primary');
    if (submitBtn && submitBtn.disabled) return;
    if (submitBtn) submitBtn.disabled = true;
    financeForm.dataset.idempotencyKey = financeForm.dataset.idempotencyKey
      || (crypto.randomUUID ? crypto.randomUUID() : `fin-${Date.now()}-${Math.random()}`);
    try {
      const payload = Object.fromEntries(new FormData(financeForm).entries());
      payload.idempotencyKey = financeForm.dataset.idempotencyKey;
      const out = await api('/api/admin/finance-entries', { method: 'POST', body: JSON.stringify(payload) });
      toast(out.message || 'Lançamento adicionado.');
      adminState.financeTab='expenses'; adminState.financeEntryOpen=false; adminDashboard('finance');
    } catch (err) { if (submitBtn) submitBtn.disabled = false; toast(err.message); }
  });

  const boletoTestForm = document.getElementById('boletoTestForm');
  if (boletoTestForm) boletoTestForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = boletoTestForm.querySelector('button[type="submit"]');
    const resultEl = document.getElementById('boletoTestResult');
    if (submitBtn && submitBtn.disabled) return;
    if (submitBtn) submitBtn.disabled = true;
    // Mesma tentativa em caso de reenvio do formulário: não duplica o boleto.
    boletoTestForm.dataset.requestId = boletoTestForm.dataset.requestId
      || (crypto.randomUUID ? crypto.randomUUID() : `boleto-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try {
      const payload = Object.fromEntries(new FormData(boletoTestForm).entries());
      payload.requestId = boletoTestForm.dataset.requestId;
      const out = await api('/api/admin/boleto-test', { method: 'POST', body: JSON.stringify(payload) });
      boletoTestForm.reset();
      delete boletoTestForm.dataset.requestId;
      toast(out.message);
      if (resultEl) resultEl.textContent = `${out.message} Pagamento Mercado Pago: ${out.mpPaymentId}.`;
    } catch (err) {
      // Mantém os campos para corrigir/reenviar a mesma tentativa sem duplicar.
      toast(err.message);
      if (resultEl) resultEl.textContent = err.message;
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
  const settingsForm = document.getElementById('settingsForm');
  if (settingsForm) settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(settingsForm);
    const payload = Object.fromEntries(fd.entries()); payload.acceptNewBookings = fd.has('acceptNewBookings');
    try { const out = await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify(payload) }); toast(out.message); adminState.settingsFormOpen = false; adminDashboard('settings'); }
    catch (err) { toast(err.message); }
  });
  document.querySelectorAll('input[name="accessMode"]').forEach(radio => radio.addEventListener('change', () => {
    const manual = document.querySelector('input[name="accessMode"]:checked')?.value === 'manual';
    window.toggleManualPasswordFields(manual);
    document.getElementById('staffSubmitBtn').textContent = manual ? 'Criar com senha manual' : 'Cadastrar e enviar link';
    document.getElementById('accessModeHint').textContent = manual
      ? 'Contingência: você define a senha inicial e precisa repassá-la por canal seguro.'
      : 'Ao salvar, enviaremos um link seguro para o e-mail informado. Ele vale por 7 dias, só pode ser usado uma vez e você não verá a senha criada.';
    const status = document.getElementById('staffStatus');
    if (status && status.value !== 'inactive') status.value = manual ? 'active' : 'pending';
  }));
  document.querySelectorAll('input[name="roles"]').forEach(box => box.addEventListener('change', () => {
    const psych = document.querySelector('input[name="roles"][value="psicologo"]')?.checked;
    const fields = document.getElementById('psychFields');
    if (fields) fields.hidden = !psych;
    const note = document.getElementById('nonPsychNote'); if (note) note.hidden = psych;
  }));
  const waitlistForm = document.getElementById('waitlistForm');
  if (waitlistForm) waitlistForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const out = await api('/api/waitlist', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(waitlistForm).entries())) });
      toast(out.message || 'Adicionado à lista de espera.');
      adminDashboard('overview');
    } catch (err) { toast(err.message); }
  });
  const rhNotificationForm = document.getElementById('rhNotificationForm');
  if (rhNotificationForm) rhNotificationForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = Object.fromEntries(new FormData(rhNotificationForm).entries());
    try { const out = await api('/api/rh/notifications', { method:'POST', body:JSON.stringify(payload) }); toast(out.message); await adminDashboard('team'); }
    catch (err) { const el = document.getElementById('rhNotificationError'); if (el) el.textContent = err.message; toast(err.message); }
  });
  const staffForm = document.getElementById('staffForm');
  // Wizard funcionário: validação por etapa, voltar/continuar, revisão.
  if (staffForm && staffForm.classList.contains('staff-wizard')) {
    const errEl = document.getElementById('staffError');
    const val = (name) => staffForm.querySelector(`[name="${name}"]`)?.value?.trim() || '';
    const checked = (name) => [...staffForm.querySelectorAll(`input[name="${name}"]:checked`)].map(x => x.value);
    const failStep = (msg, selector) => { errEl.textContent = msg; staffForm.querySelector(selector)?.focus(); return false; };
    const validateStep = (step) => {
      errEl.textContent = '';
      if (step === 1) {
        if (val('name').length < 3) return failStep('Informe o nome completo.', '[name="name"]');
        const birth = val('birthDate');
        if (birth && (Number.isNaN(Date.parse(birth)) || birth > new Date().toISOString().slice(0,10))) return failStep('Data de nascimento inválida.', '[name="birthDate"]');
        const cpf = val('cpf').replace(/\D/g,'');
        if (cpf && cpf.length !== 11) return failStep('CPF deve ter 11 dígitos.', '[name="cpf"]');
        const salary = val('salary');
        if (salary !== '' && (!(Number(salary.replace(',','.')) >= 0))) return failStep('Salário deve ser maior ou igual a zero.', '[name="salary"]');
        if (!checked('roles').length) return failStep('Marque pelo menos um cargo/perfil.', 'input[name="roles"]');
      }
      if (step === 2) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val('email'))) return failStep('Informe um e-mail válido — é para ele que vai o link de acesso.', '[name="email"]');
        const adm = val('admissionDate'), term = val('terminationDate');
        if (adm && term && term < adm) return failStep('Desligamento não pode ser anterior à admissão.', '[name="terminationDate"]');
      }
      if (step === 3) {
        if (checked('roles').includes('psicologo')) {
          if (!/^\d{2}\/\d{4,6}$/.test(val('crp').replace(/^CRP\s*/i,''))) return failStep('Perfil psicóloga/o exige CRP válido, ex.: CRP 04/87168.', '[name="crp"]');
          if (!checked('specialties').length) return failStep('Marque pelo menos um atendimento.', 'input[name="specialties"]');
          if (!checked('days').length || !checked('hours').length) return failStep('Marque dias e horários de disponibilidade.', 'input[name="days"]');
        }
        const manual = staffForm.querySelector('input[name="accessMode"]:checked')?.value === 'manual';
        if (manual && !staffForm.dataset.staffId) {
          const pw = val('password');
          if (pw.length < 10 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return failStep('Senha manual: mínimo 10 caracteres, com letra e número.', '[name="password"]');
          if (pw !== val('confirmPassword')) return failStep('A confirmação não confere com a senha definida.', '[name="confirmPassword"]');
        }
      }
      return true;
    };
    const renderReview = () => {
      const roles = checked('roles').map(r => ROLE_LABELS_UI[r] || r).join(' + ') || '—';
      const salary = val('salary');
      const psych = checked('roles').includes('psicologo');
      const rows = [
        ['Nome', val('name')], ['Nascimento', val('birthDate') ? fmtDateOnly(val('birthDate')) : '—'],
        ['CPF', val('cpf') || '—'], ['Salário mensal', salary === '' ? 'Não informado' : money(Number(salary.replace(',','.')))],
        ['Cargo / perfis', roles], ['E-mail', val('email')], ['Telefone', val('phone') || '—'],
        ['Admissão', val('admissionDate') ? fmtDateOnly(val('admissionDate')) : '—'],
        ...(psych ? [['CRP', val('crp')], ['Atendimentos', checked('specialties').join(', ')]] : []),
        ['Acesso', staffForm.dataset.staffId ? 'Conta existente' : (staffForm.querySelector('input[name="accessMode"]:checked')?.value === 'manual' ? 'Senha manual (contingência)' : `Link por e-mail para ${val('email')}`)],
      ];
      document.getElementById('staffReview').innerHTML = rows.map(([k,v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
    };
    const showStep = (step) => {
      staffForm.dataset.step = String(step);
      staffForm.querySelectorAll('[data-step-panel]').forEach(pn => { pn.hidden = Number(pn.dataset.stepPanel) !== step; });
      staffForm.querySelectorAll('[data-progress]').forEach(li => {
        const n = Number(li.dataset.progress);
        li.classList.toggle('active', n === step); li.classList.toggle('done', n < step);
      });
      document.getElementById('staffBackBtn').hidden = step === 1;
      document.getElementById('staffNextBtn').hidden = step === 4;
      document.getElementById('staffSubmitBtn').hidden = step !== 4;
      if (step === 4) renderReview();
      staffForm.querySelector(`[data-step-panel="${step}"] input:not([type="checkbox"]):not([type="radio"]), [data-step-panel="${step}"] select`)?.focus({ preventScroll: true });
    };
    document.getElementById('staffNextBtn').addEventListener('click', () => {
      const step = Number(staffForm.dataset.step || 1);
      if (validateStep(step)) showStep(Math.min(4, step + 1));
    });
    document.getElementById('staffBackBtn').addEventListener('click', () => {
      errEl.textContent = '';
      showStep(Math.max(1, Number(staffForm.dataset.step || 1) - 1));
    });
    staffForm._validateAllSteps = () => {
      for (const step of [1,2,3]) if (!validateStep(step)) { showStep(step); return false; }
      return true;
    };
    showStep(1);
  }
  if (staffForm) staffForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (staffForm._validateAllSteps && !staffForm._validateAllSteps()) return;
    const fd = new FormData(staffForm);
    const payload = Object.fromEntries(fd.entries());
    payload.roles = fd.getAll('roles');
    if (!payload.roles.length) { document.getElementById('staffError').textContent = 'Marque pelo menos um perfil.'; return; }
    payload.specialties = fd.getAll('specialties');
    payload.availability = { days: fd.getAll('days').map(Number), hours: fd.getAll('hours').map(Number) };
    payload.bookable = fd.has('bookable');
    payload.addressParts = addressPayloadFromForm(fd);
    payload.active = fd.has('active');
    payload.startDate = payload.admissionDate || '';
    payload.mustChangePassword = fd.has('mustChangePassword');
    const id = staffForm.dataset.staffId;
    if (!id && !payload.accessMode) payload.accessMode = 'email_link';
    if (payload.accessMode !== 'manual') { delete payload.password; delete payload.confirmPassword; }
    if (id && !payload.password && !payload.confirmPassword) { delete payload.password; delete payload.confirmPassword; }
    const initialPassword = payload.password || '';
    delete payload.days; delete payload.hours;
    try {
      const out = id
        ? await api(`/api/admin/staff/${id}`, { method: 'PATCH', body: JSON.stringify(payload) })
        : await api('/api/admin/staff', { method: 'POST', body: JSON.stringify(payload) });
      toast(out.message || 'Funcionário salvo.');
      adminState.editingStaffId = null; adminState.staffFormOpen = false;
      await adminDashboard('team');
      if (out.invite) showInviteResult(out, id ? 'Novo link enviado por e-mail' : 'Funcionário cadastrado — link enviado');
      else if (initialPassword && out.staff) showManualStaffResult(out, initialPassword);
    } catch (err) { document.getElementById('staffError').textContent = err.message; }
  });
}
function showManualStaffResult(out, initialPassword) {
  const el = document.getElementById('staffResult');
  if (!el) return;
  el.innerHTML = `<section class="card invite-result" role="status"><h3>Funcionário criado manualmente</h3>
    <p><strong>${esc(out.staff.name)}</strong> · ${esc(out.staff.email)} · ${esc(out.staff.roleLabel || '')}</p>
    <p>Senha inicial definida por você:</p><p class="invite-code">${esc(initialPassword)}</p>
    <p class="muted">${esc(out.message || '')} Copie agora se precisar repassar; ela não será mostrada novamente.</p>
    <p><button class="btn" data-copy-value="${esc(initialPassword)}">Copiar senha inicial</button></p></section>`;
  
}
window.copyTextValue = async (value) => { try { await navigator.clipboard.writeText(value); toast('Copiado.'); } catch (_) { toast('Copie o valor exibido na tela.'); } };
window.toggleManualPasswordFields = (force) => {
  const box = document.getElementById('manualPasswordFields');
  if (!box) return;
  const show = typeof force === 'boolean' ? force : box.hidden;
  box.hidden = !show;
  box.style.display = show ? '' : 'none';
  box.setAttribute('aria-hidden', show ? 'false' : 'true');
  const form = document.getElementById('staffForm');
  const isEditing = Boolean(form?.dataset.staffId);
  box.querySelectorAll('input, button').forEach((el) => {
    el.disabled = !show;
    if (!show && el.tagName === 'INPUT' && el.type !== 'checkbox') el.value = '';
  });
  const password = document.getElementById('staffPassword');
  const confirm = document.getElementById('staffPasswordConfirm');
  if (password) password.required = show && !isEditing;
  if (confirm) confirm.required = show && !isEditing;
  const btn = document.getElementById('toggleManualPasswordBtn');
  if (btn) btn.textContent = show ? 'Ocultar contingência manual' : 'Mostrar contingência manual';
  if (show) password?.focus();
};
window.toggleStaffPassword = () => {
  const a = document.getElementById('staffPassword'); const b = document.getElementById('staffPasswordConfirm');
  const show = a.type === 'password'; a.type = show ? 'text' : 'password'; b.type = a.type;
};
window.generateStaffPassword = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%';
  const bytes = new Uint32Array(16); crypto.getRandomValues(bytes);
  let pwd = [...bytes].map(n => chars[n % chars.length]).join('');
  if (!/[A-Za-z]/.test(pwd)) pwd = 'Psi' + pwd.slice(3);
  if (!/\d/.test(pwd)) pwd = pwd.slice(0, -2) + '42';
  const a = document.getElementById('staffPassword'); const b = document.getElementById('staffPasswordConfirm');
  a.value = pwd; b.value = pwd; a.type = 'text'; b.type = 'text';
  toast('Senha forte gerada e exibida para você copiar.');
};
window.copyStaffPassword = async () => {
  const value = document.getElementById('staffPassword')?.value || '';
  if (!value) return toast('Defina ou gere uma senha primeiro.');
  try { await navigator.clipboard.writeText(value); toast('Senha copiada.'); } catch (_) { toast('Selecione e copie a senha exibida.'); }
};
window.resetStaffPassword = async (id) => {
  adminState.editingStaffId = id; adminState.staffFormOpen = true;
  await adminDashboard('team');
  setTimeout(() => window.toggleManualPasswordFields(true), 350);
  toast('Contingência manual: defina a nova senha no formulário e salve. Para o fluxo normal, use Reenviar link por e-mail.');
};
window.openDeleteStaff = (id, name) => {
  const el = document.getElementById('deleteStaffBox');
  el.innerHTML = `<section class="card danger-box" role="alertdialog" aria-labelledby="deleteStaffTitle">
    <h3 id="deleteStaffTitle">Excluir funcionário definitivamente</h3>
    <p>Você está prestes a apagar <strong>${esc(name)}</strong> do sistema. A conta, o acesso, sessões e convites serão removidos e o login deixará de funcionar.</p>
    <p class="muted">Consultas e registros financeiros históricos serão mantidos anonimizados quando necessário. Anotações clínicas não serão exibidas ao administrador.</p>
    <label>Para confirmar, digite o nome completo<input id="deleteStaffConfirmName" autocomplete="off" placeholder="${esc(name)}"></label>
    <p class="error" id="deleteStaffError" role="alert"></p>
    <div class="form-actions">
      <button class="btn danger" data-confirm-delete-staff="${esc(id)}" data-staff-name="${esc(name || 'Funcionário')}">Excluir definitivamente</button>
      <button class="btn" onclick="document.getElementById('deleteStaffBox').innerHTML=''">Cancelar</button>
    </div></section>`;
  setTimeout(() => document.getElementById('deleteStaffConfirmName')?.focus(), 250);
};
window.confirmDeleteStaff = async (id, name) => {
  const confirmName = document.getElementById('deleteStaffConfirmName').value.trim();
  const errorEl = document.getElementById('deleteStaffError');
  if (confirmName.toLowerCase() !== String(name).trim().toLowerCase()) {
    errorEl.textContent = 'Digite o nome completo exatamente como cadastrado para confirmar.';
    return;
  }
  if (!await confirmModal(`Excluir ${name} definitivamente? Esta ação remove o acesso e não pode ser desfeita.`)) return;
  try {
    const out = await api(`/api/admin/staff/${id}`, { method: 'DELETE', body: JSON.stringify({ confirm: true, confirmName }) });
    toast(out.message || 'Funcionário excluído definitivamente.');
    adminState.editingStaffId = null; adminState.staffFormOpen = false;
    await adminDashboard('team');
  } catch (e) { errorEl.textContent = e.message; }
};
window.decideScheduleRequest = async (id, decision) => {
  const note = await promptModal({ title: decision === 'approve' ? 'Aprovar alteração' : 'Recusar solicitação', label: decision === 'approve' ? 'Observação administrativa opcional' : 'Motivo administrativo opcional', multiline: true, confirmLabel: decision === 'approve' ? 'Aprovar' : 'Recusar' });
  if (note === null) return;
  try {
    const out = await api(`/api/schedule-change-requests/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision, note }) });
    toast(out.message);
    adminDashboard('overview');
  } catch (e) { toast(e.message); }
};
window.toggleWaitlistForm = (open) => {
  const box = document.getElementById('waitlistFormBox');
  if (!box) return;
  box.hidden = !open;
  if (open) box.querySelector('input[name="name"]')?.focus();
};
window.updateWaitlist = async (id, status) => {
  try {
    const out = await api(`/api/waitlist/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
    toast(out.message);
    adminDashboard('overview');
  } catch (e) { toast(e.message); }
};
window.receptionSessionLink = async (id) => {
  const sessionLink = await promptModal({ title: 'Link da sessão', label: 'Cole o link https da sessão. Ele será salvo e enviado ao cliente por e-mail', placeholder: 'https://…', required: true, inputType: 'url', confirmLabel: 'Salvar e enviar' });
  if (!sessionLink) return;
  try {
    const out = await api(`/api/admin/appointments/${id}/session-link`, { method: 'POST', body: JSON.stringify({ sessionLink, sendEmail: true }) });
    toast(out.message);
    adminDashboard('appointments');
  } catch (e) { toast(e.message); }
};
window.receptionReminder = async (id) => {
  if (!await confirmModal('Enviar lembrete desta consulta ao cliente por e-mail?')) return;
  try {
    const out = await api(`/api/admin/appointments/${id}/reminder`, { method: 'POST', body: JSON.stringify({}) });
    toast(out.message);
  } catch (e) { toast(e.message); }
};
window.receptionAttendance = async (id, attendance) => {
  try {
    const out = await api(`/api/admin/appointments/${id}`, { method: 'PATCH', body: JSON.stringify({ attendance }) });
    toast(out.message || 'Presença administrativa registrada.');
    adminDashboard('appointments');
  } catch (e) { toast(e.message); }
};
window.openAllNotifications = () => {
  const popup = document.getElementById('notificationPopup'); if (popup) popup.hidden = true;
  notificationState.page = 1;
  if (panelMode) history.pushState(null, '', panelHashFor('dashboard', 'notifications'));
  if (isPsychologistOnlyUi()) psychologistDashboard('notifications'); else adminDashboard('notifications');
};
window.markNotificationRead = async (id) => {
  try { await api(`/api/notifications/${id}/read`, { method: 'POST', body: JSON.stringify({}) }); toast('Notificação marcada como lida.'); refreshNotificationPopup(); if (isPsychologistOnlyUi()) psychologistDashboard('notifications'); else adminDashboard('notifications'); }
  catch (e) { toast(e.message); }
};
window.markAllNotificationsRead = async () => {
  try { await api('/api/notifications/read-all', { method: 'POST', body: JSON.stringify({}) }); toast('Notificações marcadas como lidas.'); refreshNotificationPopup(); if (isPsychologistOnlyUi()) psychologistDashboard('notifications'); else adminDashboard('notifications'); }
  catch (e) { toast(e.message); }
};
window.openNotification = async (id, tab) => {
  try { await api(`/api/notifications/${id}/read`, { method: 'POST', body: JSON.stringify({}) }); } catch (_) {}
  refreshNotificationPopup();
  if (isPsychologistOnlyUi()) return psychologistDashboard(tab === 'clients' ? 'clients' : 'agenda');
  const allowed = ['overview','appointments','clients','finance','team','marketing','settings','audit','notifications'];
  return adminTab(allowed.includes(tab) ? tab : 'overview');
};
const fileToBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
  reader.onerror = reject;
  reader.readAsDataURL(file);
});
window.openEmployeeFiles = async (employeeId, employeeName = 'Funcionário') => {
  document.getElementById('employeeFilesModal')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay'; overlay.id = 'employeeFilesModal';
  overlay.innerHTML = `<div class="modal-card patient-files-card" role="dialog" aria-modal="true" aria-labelledby="employeeFilesTitle">
    <div class="booking-panel-head"><div><p class="eyebrow">Ficha do funcionário</p><h2 id="employeeFilesTitle">Arquivos — ${esc(employeeName)}</h2>
    <p class="muted small">Somente administrador geral/RH. PDF, imagem ou TXT até 2 MB.</p></div>
    <button type="button" class="btn" id="efClose" data-modal-own-close>Fechar</button></div>
    <div id="efList"><p class="muted">Carregando arquivos…</p></div>
    <form id="efForm" class="form-grid form-panel">
      <label>Arquivo<input name="file" type="file" required accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,application/pdf,image/png,image/jpeg,image/webp,text/plain"></label>
      <label>Descrição opcional<input name="description" maxlength="300"></label>
      <label class="span-2">Observações<input name="observations" maxlength="1000"></label>
      <p class="error small span-2" id="efError" role="alert"></p>
      <div class="row-actions span-2"><button type="submit" class="btn primary">Enviar arquivo</button></div>
    </form></div>`;
  mountModal(overlay);
  const close = () => { unmountModal(overlay); if (isPureClientUi()) views.clientArea(); };
  overlay.querySelector('#efClose').addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  const load = async () => {
    try {
      const out = await api(`/api/admin/staff/${encodeURIComponent(employeeId)}/files`);
      overlay.querySelector('#efList').innerHTML = out.files.length ? out.files.map(f => `<article class="psych-row">
        <div class="psych-row-main"><strong>${esc(f.filename)}</strong>
        <span class="muted small">${Math.ceil((f.size || 0) / 1024)} KB · ${fmtDate(f.createdAt)}${f.description ? ' · ' + esc(f.description) : ''}${f.observations ? ' · ' + esc(f.observations) : ''}</span></div>
        <div class="row-actions"><a class="btn" href="/api/employee-files/${f.id}/download" download>Baixar</a>
        <button type="button" class="btn danger-outline" data-ef-delete="${f.id}">Excluir</button></div></article>`).join('')
        : emptyState('Nenhum arquivo do funcionário', 'Envie documentos do RH pelo formulário abaixo.');
      overlay.querySelectorAll('[data-ef-delete]').forEach(btn => btn.addEventListener('click', async () => {
        if (!await confirmModal('Excluir este arquivo do funcionário definitivamente?')) return;
        try { await api(`/api/employee-files/${btn.dataset.efDelete}`, { method:'DELETE', body:JSON.stringify({}) }); toast('Arquivo excluído.'); load(); }
        catch (e) { toast(e.message); }
      }));
    } catch (e) { overlay.querySelector('#efList').innerHTML = emptyState('Não foi possível carregar', e.message); }
  };
  overlay.querySelector('#efForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target); const file = fd.get('file');
    const errorEl = overlay.querySelector('#efError');
    try {
      if (!file || !file.size) throw new Error('Escolha um arquivo.');
      if (file.size > 2 * 1024 * 1024) throw new Error('Arquivo maior que 2 MB.');
      const contentBase64 = await fileToBase64(file);
      await api(`/api/admin/staff/${encodeURIComponent(employeeId)}/files`, { method:'POST', body:JSON.stringify({
        filename:file.name, mimeType:file.type, size:file.size, contentBase64,
        description:fd.get('description') || '', observations:fd.get('observations') || '',
      }) });
      toast('Arquivo do funcionário enviado.'); e.target.reset(); load();
    } catch (err) { errorEl.textContent = err.message; }
  });
  load();
};
window.openPatientFiles = async (patientId, patientName = 'Paciente') => {
  document.getElementById('patientFilesModal')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay'; overlay.id = 'patientFilesModal';
  overlay.innerHTML = `<div class="modal-card patient-files-card" role="dialog" aria-modal="true" aria-labelledby="patientFilesTitle">
    <div class="booking-panel-head"><div><p class="eyebrow">Ficha do paciente</p><h2 id="patientFilesTitle">Arquivos — ${esc(patientName)}</h2>
    <p class="muted small">Clínico: somente psicóloga/o atribuída/o. Administrativo: psicóloga/o atribuída/o ou administrador geral.</p></div>
    <button type="button" class="btn" id="pfClose" data-modal-own-close>Fechar</button></div>
    <div id="pfList"><p class="muted">Carregando arquivos…</p></div>
    <form id="pfForm" class="form-grid form-panel">
      <label>Tipo<select name="category" required>
        <option value="">Selecione o tipo</option>
        <option value="administrative">Administrativo</option>
        ${hasRoleUi('psicologo') ? '<option value="clinical">Clínico (só psicóloga/o atribuída/o)</option>' : ''}
      </select></label>
      <label>Arquivo PDF/imagem/TXT até 2 MB<input name="file" type="file" required accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,application/pdf,image/png,image/jpeg,image/webp,text/plain"></label>
      <label class="span-2">Descrição opcional<input name="description" maxlength="300"></label>
      <p class="error small span-2" id="pfError" role="alert"></p>
      <div class="row-actions span-2"><button type="submit" class="btn primary">Enviar arquivo</button></div>
    </form></div>`;
  mountModal(overlay);
  const close = () => { unmountModal(overlay); if (isPureClientUi()) views.clientArea(); };
  overlay.querySelector('#pfClose').addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  const load = async () => {
    try {
      const out = await api(`/api/patients/${encodeURIComponent(patientId)}/files`);
      overlay.querySelector('#pfList').innerHTML = out.files.length ? out.files.map(f => `<article class="psych-row">
        <div class="psych-row-main"><strong>${esc(f.filename)}</strong>
        <span class="muted small">${f.category === 'clinical' ? 'Clínico' : 'Administrativo'} · ${Math.ceil((f.size || 0) / 1024)} KB · ${fmtDate(f.createdAt)}${f.description ? ' · ' + esc(f.description) : ''}</span></div>
        <div class="row-actions"><a class="btn" href="/api/patient-files/${encodeURIComponent(f.id)}/download" download>Baixar</a>
        <button type="button" class="btn danger-outline" data-pf-delete="${esc(f.id)}" data-pf-category="${esc(f.category)}">${f.category === 'clinical' ? 'Arquivar' : 'Excluir'}</button></div></article>`).join('')
        : emptyState('Nenhum arquivo visível', 'Envie pelo formulário abaixo, conforme seu perfil.');
      overlay.querySelectorAll('[data-pf-delete]').forEach(btn => btn.addEventListener('click', async () => {
        const clinical = btn.dataset.pfCategory === 'clinical';
        const reason = clinical ? window.prompt('Motivo para arquivar o arquivo clínico:') : '';
        if (clinical && (!reason || reason.trim().length < 5)) return;
        if (!clinical && !await confirmModal('Excluir este arquivo do paciente?')) return;
        try { const out = await api(`/api/patient-files/${btn.dataset.pfDelete}`, { method: 'DELETE', body: JSON.stringify({ reason: reason || '' }) }); toast(out.message || 'Arquivo excluído.'); load(); }
        catch (e) { toast(e.message); }
      }));
    } catch (e) { overlay.querySelector('#pfList').innerHTML = emptyState('Sem acesso aos arquivos', e.message); }
  };
  overlay.querySelector('#pfForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target; const file = form.elements.file.files[0];
    const errorEl = overlay.querySelector('#pfError');
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { errorEl.textContent = 'Arquivo maior que 2 MB.'; return; }
    try {
      const out = await api(`/api/patients/${encodeURIComponent(patientId)}/files`, { method: 'POST', body: JSON.stringify({
        category: form.elements.category.value, filename: file.name, mimeType: file.type || 'text/plain',
        description: form.elements.description.value, contentBase64: await fileToBase64(file),
      }) });
      toast(out.message); form.reset(); load();
    } catch (err) { errorEl.textContent = err.message; }
  });
  await load();
};
window.uploadFinanceReceipt = async (entryId, replacing = false) => {
  if (replacing && !await confirmModal('Substituir o comprovante atual deste lançamento? O arquivo anterior será trocado e a troca fica auditada.')) return;
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.pdf,.png,.jpg,.jpeg,.webp,.txt,application/pdf,image/png,image/jpeg,image/webp,text/plain';
  input.addEventListener('change', async () => {
    const file = input.files[0]; if (!file) return;
    if (file.size > 2 * 1024 * 1024) return toast('Comprovante maior que 2 MB.');
    try {
      const out = await api(`/api/admin/finance-entries/${entryId}/receipt`, { method: 'POST', body: JSON.stringify({
        filename: file.name, mimeType: file.type || 'text/plain', contentBase64: await fileToBase64(file),
      }) });
      toast(out.message); adminDashboard('finance');
    } catch (e) { toast(e.message); }
  });
  input.click();
};
window.deleteFinanceReceipt = async (entryId) => {
  if (!await confirmModal('Remover o comprovante deste lançamento?')) return;
  try { const out = await api(`/api/admin/finance-entries/${entryId}/receipt`, { method: 'DELETE' }); toast(out.message); adminDashboard('finance'); }
  catch (e) { toast(e.message); }
};
window.toggleMarketingForm = (open) => { adminState.marketingFormOpen = !!open; adminDashboard('marketing').then(() => { if (open) document.querySelector('#ideaForm input[name="title"]')?.focus(); }); };
window.toggleSettingsForm = (open) => { adminState.settingsFormOpen = !!open; adminDashboard('settings'); };
window.toggleEmailForm = (open) => { adminState.emailFormOpen = !!open; adminDashboard('settings').then(() => {  }); };
const refreshClientsScreen = () => isPsychologistOnlyUi() ? psychologistDashboard('clients') : adminDashboard('clients');
window.toggleClientDetails = async (id, forceOpen = false) => {
  const opening = forceOpen || String(adminState.expandedClientId || '') !== String(id);
  adminState.expandedClientId = opening ? id : null;
  adminState.clientEditOpen = false;
  if (!opening) { adminState.clientDetail = null; await refreshClientsScreen(); return; }
  await refreshClientsScreen();
  try {
    adminState.clientDetail = await api(`/api/admin/clients/${encodeURIComponent(id)}`);
    await refreshClientsScreen();
  } catch (err) { toast(err.message); }
};
window.toggleClientEdit = async (open) => {
  adminState.clientEditOpen = !!open;
  await adminDashboard('clients');
  if (open) setTimeout(() => document.querySelector('#clientEditForm input[name="name"]')?.focus({ preventScroll: true }), 90);
};
/* v102: da ficha direto para Agendamentos já filtrado nesta pessoa,
   todas as datas e todos os status (servidor filtra por cliente,
   incluindo registros vinculados). Limpar volta para a agenda geral. */
window.viewClientAppointments = (id) => {
  const person = (adminState.clientDetail && String(adminState.clientDetail.client?.id || '') === String(id)
    ? adminState.clientDetail.client : null)
    || manualState.patients.find(p => String(p.id) === String(id)) || null;
  adminState.agendaClientId = String(id);
  adminState.agendaClientName = person?.name || '';
  adminState.agendaRange = 'all';
  adminState.agendaQ = ''; adminState.agendaStatus = ''; adminState.agendaPsychologist = '';
  adminState.agendaFrom = ''; adminState.agendaTo = ''; adminState.agendaPage = 1;
  adminState.expandedClientId = null; adminState.clientDetail = null; adminState.clientEditOpen = false;
  if (panelMode) history.pushState(null, '', panelHashFor('dashboard', 'appointments'));
  adminDashboard('appointments');
};
window.clearAgendaClientFilter = () => {
  adminState.agendaClientId = ''; adminState.agendaClientName = '';
  adminState.agendaRange = 'today'; adminState.agendaPage = 1;
  adminDashboard('appointments');
};
window.viewsProfile = (open, clientContext = false) => views.profile(open, clientContext);
window.adminTab = (tab) => { if (panelMode) history.pushState(null, '', panelHashFor('dashboard', tab)); adminDashboard(tab); };
window.adminNewPatient = async () => { manualState.editingId = null; manualState.editingPatient = null; manualState.formOpen = true; manualState.flash = ''; await adminDashboard('clients'); document.querySelector('#manualPatientForm input[name="name"]')?.focus(); };
window.adminNewStaff = async () => { adminState.editingStaffId = null; adminState.staffFormOpen = true; await adminDashboard('team'); document.querySelector('#staffForm input[name="name"]')?.focus(); };
window.editStaff = async (id) => { adminState.editingStaffId = id; adminState.staffFormOpen = true; await adminDashboard('team'); };
window.cancelEditStaff = () => { adminState.editingStaffId = null; adminState.staffFormOpen = false; adminDashboard('team'); };
window.applyTeamFilters = () => { adminState.teamQ = document.getElementById('teamQ').value; adminState.teamRole = document.getElementById('teamRole').value; adminState.teamStatus = document.getElementById('teamStatus').value; adminState.teamPage = 1; adminDashboard('team'); };
window.setAgendaRange = (range) => {
  adminState.agendaRange = ['today','next7','next30','custom','all'].includes(range) ? range : 'today';
  if (adminState.agendaRange === 'custom' && !adminState.agendaFrom) {
    adminState.agendaFrom = dayKey(new Date().toISOString());
    adminState.agendaTo = adminState.agendaFrom;
  }
  adminState.agendaPage = 1; adminDashboard('appointments');
};
window.applyAgendaFilters = () => {
  adminState.agendaQ = document.getElementById('agendaQ')?.value || '';
  adminState.agendaStatus = document.getElementById('agendaStatus')?.value || '';
  adminState.agendaPsychologist = document.getElementById('agendaPsychologist')?.value || '';
  if (adminState.agendaRange === 'custom') {
    adminState.agendaFrom = document.getElementById('agendaFrom')?.value || adminState.agendaFrom;
    adminState.agendaTo = document.getElementById('agendaTo')?.value || adminState.agendaFrom;
  }
  adminState.agendaPage = 1; adminDashboard('appointments');
};
window.clearAgendaFilters = () => { adminState.agendaQ = ''; adminState.agendaStatus = ''; adminState.agendaPsychologist = ''; adminState.agendaRange = 'today'; adminState.agendaFrom = ''; adminState.agendaTo = ''; adminState.agendaClientId = ''; adminState.agendaClientName = ''; adminState.agendaPage = 1; adminDashboard('appointments'); };
window.financeTab = (tab) => { adminState.financeTab = tab; if (tab !== 'expenses') adminState.financeEntryOpen = false; adminDashboard('finance'); };
window.toggleFinanceEntry = (open) => { adminState.financeTab = 'expenses'; adminState.financeEntryOpen = !!open; adminDashboard('finance'); };
window.openFinanceEntry = () => { adminState.financeTab = 'expenses'; adminState.financeEntryOpen = true; adminDashboard('finance'); };
window.applyFinanceFilters = () => { adminState.financeQ = document.getElementById('financeQ').value; adminState.financeStatus = document.getElementById('financeStatus').value; adminState.paymentsPage = 1; adminDashboard('finance'); };
window.applyReceivableFilter = () => { adminState.financeQ = document.getElementById('financeQ').value; adminState.paymentsPage = 1; adminDashboard('finance'); };
window.applyRefundsFilter = () => { adminState.refundsQ = document.getElementById('refundsQ').value; adminState.refundsPage = 1; adminDashboard('finance'); };
window.applyPlansFilter = () => { adminState.plansQ = document.getElementById('plansQ').value; adminState.plansStatus = document.getElementById('plansStatus').value; adminState.plansPage = 1; adminDashboard('finance'); };
window.applyFinancePeriod = () => { adminState.financePeriod = Number(document.getElementById('financePeriod').value); adminDashboard('finance'); };
window.applyFinanceItemFilter = () => { adminState.financeItemQ = document.getElementById('financeItemQ').value; adminDashboard('finance'); };
window.setFinanceEntryStatus = async (id, status) => { try { const out = await api(`/api/admin/finance-entries/${id}`, { method:'PATCH', body: JSON.stringify({ status }) }); toast(out.message); adminDashboard('finance'); } catch(e) { toast(e.message); } };
window.correctReceivableAmount = async (id, currentAmount = 0, paidAmount = 0) => {
  const raw = await promptModal({
    title: 'Corrigir valor a receber',
    label: `Valor correto a baixar (R$)${paidAmount > 0 ? ` · já pago nesta consulta: ${money(paidAmount)}` : ''}`,
    inputType: 'number', required: true, confirmLabel: 'Salvar valor corrigido',
    initialValue: Number(currentAmount || 0).toFixed(2),
  });
  if (raw === null || raw === '') return;
  const amount = Number(String(raw).replace(',', '.'));
  if (!Number.isFinite(amount) || amount < 0.01) return toast('Informe um valor válido de pelo menos R$ 0,01.');
  const settle = await confirmModal(`Salvar ${money(amount)} como valor correto desta conta e já baixar como pago?\n\nA consulta será sincronizada para esse valor, sem deixar saldo residual.`, { confirmLabel: 'Corrigir e baixar como pago', cancelLabel: 'Só corrigir, baixar depois' });
  try {
    const out = await api(`/api/admin/finance-entries/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: JSON.stringify(settle ? { amount, status: 'paid' } : { amount }),
    });
    toast(out.message || 'Valor corrigido.');
    adminDashboard('finance');
  } catch (e) { toast(e.message); }
};
window.bulkFinanceStatus = async (type = '') => {
  const checks = [...document.querySelectorAll('.finance-bulk-check:checked')].filter(c => !type || c.dataset.type === type);
  if (!checks.length) return toast('Selecione pelo menos um lançamento pendente.');
  const label = type === 'revenue' ? 'recebidas' : type === 'expense' ? 'pagas' : 'pagos/recebidos';
  if (!await confirmModal(`Marcar ${checks.length} lançamento(s) selecionado(s) como ${label}?`)) return;
  try {
    const groups = type ? [[type, checks]] : ['revenue','expense'].map(t => [t, checks.filter(c => c.dataset.type === t)]).filter(([,list]) => list.length);
    let total = 0;
    for (const [groupType, list] of groups) {
      const out = await api('/api/admin/finance-entries/bulk-status', { method:'POST', body:JSON.stringify({ ids:list.map(c=>c.value), status:'paid', type:groupType }) });
      total += out.count || list.length;
    }
    toast(`${total} lançamento(s) baixado(s).`); adminDashboard('finance');
  } catch (e) { toast(e.message); }
};
window.applyEntriesFilter = () => { adminState.entriesQ = document.getElementById('entriesQ').value; adminState.entriesType = document.getElementById('entriesType').value; adminState.entriesStatus = document.getElementById('entriesStatus').value; adminState.entriesPage = 1; adminDashboard('finance'); };
window.applyEmailFilters = () => { adminState.emailQ = document.getElementById('emailQ').value; adminState.emailStatus = document.getElementById('emailStatusFilter').value; adminState.emailPage = 1; adminDashboard('settings'); };
window.applyClientFilter = () => {
  const q = document.getElementById('clientQ')?.value || '';
  const origin = document.getElementById('clientOrigin')?.value || '';
  const status = document.getElementById('clientStatus')?.value || '';
  if (isPsychologistOnlyUi()) {
    psychClientState.q = q; psychClientState.origin = origin; psychClientState.status = status; psychClientState.page = 1;
    psychologistDashboard('clients'); return;
  }
  adminState.clientQ = q; adminState.clientOrigin = origin; adminState.clientStatus = status; adminState.clientPage = 1;
  adminDashboard('clients');
};
window.clearClientFilters = () => {
  if (isPsychologistOnlyUi()) { psychClientState.q = ''; psychClientState.origin = ''; psychClientState.status = ''; psychClientState.page = 1; psychologistDashboard('clients'); return; }
  adminState.clientQ = ''; adminState.clientOrigin = ''; adminState.clientStatus = ''; adminState.clientPage = 1;
  adminDashboard('clients');
};
window.psychClientPage = (kind, page) => { psychClientState.page = page; psychologistDashboard('clients'); };
window.applyAuditFilter = () => { adminState.auditQ = document.getElementById('auditQ').value; adminState.auditPage = 1; adminDashboard('audit'); };
window.applyMarketingFilters = () => { adminState.marketingQ = document.getElementById('marketingQ').value; adminState.marketingStatus = document.getElementById('marketingStatusFilter').value; adminState.marketingPage = 1; adminDashboard('marketing'); };
window.regenerateInvite = async (id) => {
  if (!await confirmModal('Enviar um novo link por e-mail? O link anterior será invalidado.')) return;
  try { const out = await api(`/api/admin/staff/${id}/invite`, { method: 'POST' }); await adminDashboard('team'); showInviteResult(out, 'Novo link enviado por e-mail'); toast(out.message); }
  catch (e) { toast(e.message); }
};
window.toggleStaffStatus = async (id, status) => {
  if (!await confirmModal(status === 'inactive' ? 'Desativar este funcionário e encerrar sessões?' : 'Reativar este funcionário?')) return;
  try { const out = await api(`/api/admin/staff/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }); toast(out.message); adminDashboard('team'); }
  catch (e) { toast(e.message); }
};
window.assignPsychologist = async (id, psychologistId) => {
  if (!psychologistId) { toast('Escolha a psicóloga/o.'); adminDashboard('appointments'); return; }
  try { const out = await api(`/api/admin/appointments/${id}`, { method: 'PATCH', body: JSON.stringify({ psychologistId }) }); toast(out.message); document.querySelectorAll('.modal-overlay').forEach(o=>unmountModal(o)); adminDashboard('appointments'); }
  catch (e) { toast(e.message); adminDashboard('appointments'); }
};
window.copyInviteCode = async (code) => { try { await navigator.clipboard.writeText(code); toast('Código copiado.'); } catch (_) { toast('Copie o código exibido na tela.'); } };

/* v68 financeiro: modais de reembolso, revisão, plano e edição de lançamento */
function financeFormModal({ title, intro = '', fieldsHtml, confirmLabel, validate = null }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay action-modal-overlay';
    overlay.innerHTML = `<div class="modal-card action-modal-card" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="action-modal-head"><h2>${esc(title)}</h2></div>
      ${intro ? `<p class="muted small">${intro}</p>` : ''}
      <form class="form-grid finance-modal-form">${fieldsHtml}
        <p class="error span-2" data-finance-modal-error role="alert"></p>
        <div class="modal-actions span-2">
          <button type="button" class="btn" data-finance-modal-cancel>Cancelar</button>
          <button type="submit" class="btn primary">${esc(confirmLabel)}</button>
        </div>
      </form></div>`;
    let done = false;
    const finish = (value) => { if (done) return; done = true; unmountModal(overlay); resolve(value); };
    overlay._modalCloseAction = () => finish(null);
    overlay.querySelector('[data-finance-modal-cancel]').addEventListener('click', () => finish(null));
    const form = overlay.querySelector('form');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn.disabled) return;
      const data = Object.fromEntries(new FormData(form).entries());
      const error = validate ? validate(data) : '';
      if (error) { form.querySelector('[data-finance-modal-error]').textContent = error; return; }
      finish({ data, form, overlay });
    });
    mountModal(overlay);
    form.querySelector('input,select,textarea')?.focus();
  });
}
async function openRefundModal(btn) {
  const amount = Number(btn.dataset.amount || 0);
  const who = btn.dataset.clientName || 'cliente';
  const when = btn.dataset.slot ? ` da consulta de ${fmtDate(btn.dataset.slot)}` : '';
  const result = await financeFormModal({
    title: 'Registrar / executar reembolso',
    intro: `Reembolso para <strong>${esc(who)}</strong>${esc(when)}. Valor devido restante: <strong>${money(amount)}</strong>. A ação fica auditada.`,
    confirmLabel: 'Executar / registrar',
    validate: (data) => {
      const value = Number(String(data.amount || '').replace(',', '.'));
      if (!(value > 0) || value > amount + 0.001) return `Informe um valor entre R$ 0,01 e ${money(amount)}.`;
      if (data.mode === 'manual' && !String(data.manualReference || '').trim()) return 'No modo manual, informe a referência da devolução já executada.';
      return '';
    },
    fieldsHtml: `
      <label class="span-2">Modo<select name="mode">
        <option value="auto" selected>Automático (Mercado Pago, se possível)</option>
        <option value="mercadopago">Mercado Pago (API)</option>
        <option value="manual">Manual (já executei fora do sistema)</option>
      </select></label>
      <label>Valor (R$)<input name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0,00" value="${amount.toFixed(2)}" required></label>
      <label>Referência (obrigatória no manual)<input name="manualReference" maxlength="160" placeholder="ID do reembolso / comprovante"></label>
      <label class="span-2">Nota (opcional)<textarea name="note" rows="2" maxlength="500"></textarea></label>`,
  });
  if (!result) return;
  const { data, form, overlay } = result;
  const submitBtn = form.querySelector('button[type="submit"]');
  const errorEl = form.querySelector('[data-finance-modal-error]');
  const value = Number(String(data.amount || '').replace(',', '.'));
  submitBtn.disabled = true; submitBtn.textContent = 'Registrando…';
  try {
    btn.dataset.idempotencyKey = btn.dataset.idempotencyKey
      || (crypto.randomUUID ? crypto.randomUUID() : `refund-${Date.now()}-${Math.random()}`);
    const out = await api(`/api/admin/appointments/${encodeURIComponent(btn.dataset.appointmentId)}/refund`, {
      method: 'POST',
      body: JSON.stringify({ confirm: true, mode: data.mode, amount: value,
        manualReference: String(data.manualReference || '').trim(),
        note: String(data.note || '').trim(), idempotencyKey: btn.dataset.idempotencyKey }),
    });
    if (out.pending) {
      submitBtn.disabled = false; submitBtn.textContent = 'Executar / registrar';
      errorEl.textContent = out.error || 'Reembolso aguardando confirmação do Mercado Pago. Não repita: o sistema reconcilia automaticamente.';
      return;
    }
    unmountModal(overlay);
    toast(out.message || `Reembolso de ${money(value)} registrado.`);
    adminDashboard('finance');
  } catch (err) {
    submitBtn.disabled = false; submitBtn.textContent = 'Executar / registrar';
    errorEl.textContent = `${err.message} Confira no Mercado Pago se ele já foi executado antes de tentar de novo, para não duplicar.`;
  }
}
window.resolvePaymentReview = async (id) => {
  const result = await financeFormModal({
    title: 'Resolver revisão de pagamento',
    intro: 'Estorno, contestação ou duplicidade detectados. Decida o que aconteceu com o dinheiro; a decisão fica auditada.',
    confirmLabel: 'Resolver revisão',
    validate: (data) => String(data.note || '').trim() ? '' : 'Informe a nota da decisão.',
    fieldsHtml: `
      <label class="span-2">O que aconteceu?<select name="resolution">
        <option value="money_out" selected>Dinheiro saiu de vez (manter subtração do realizado)</option>
        <option value="restored">Dinheiro foi restaurado (desfazer a subtração)</option>
      </select></label>
      <label class="span-2">Nota da decisão (obrigatória)<textarea name="note" rows="3" maxlength="500" required placeholder="Ex.: conferido no painel do Mercado Pago em ..."></textarea></label>`,
  });
  if (!result) return;
  const { data, form, overlay } = result;
  const submitBtn = form.querySelector('button[type="submit"]');
  const errorEl = form.querySelector('[data-finance-modal-error]');
  submitBtn.disabled = true;
  try {
    const out = await api(`/api/admin/payments/${encodeURIComponent(id)}/resolve-review`, {
      method: 'POST', body: JSON.stringify({ resolution: data.resolution, note: String(data.note).trim() }),
    });
    unmountModal(overlay); toast(out.message); adminDashboard('finance');
  } catch (err) { submitBtn.disabled = false; errorEl.textContent = err.message; }
};
window.cancelUserPlan = async (id) => {
  const plan = (window._financePlans || []).find(p => String(p.id) === String(id));
  if (!plan) return toast('Plano não encontrado nesta tela. Atualize o Financeiro.');
  const suggestion = plan.refundSuggestion || { amount: 0, basis: '' };
  const result = await financeFormModal({
    title: 'Cancelar plano',
    intro: `<strong>${esc(plan.planName)}</strong> de <strong>${esc(plan.clientName || 'cliente')}</strong>: ${plan.creditsRemaining || 0} crédito(s) restante(s) serão revogados e não poderão mais ser usados. Sugestão de reembolso: <strong>${money(suggestion.amount)}</strong> (${esc(suggestion.basis || '')}). Confirme o valor; ele entra em A pagar.`,
    confirmLabel: 'Cancelar plano',
    validate: (data) => Number(String(data.refundAmount || '').replace(',', '.')) >= 0 ? '' : 'Informe um valor de reembolso válido.',
    fieldsHtml: `
      <label>Reembolso (R$)<input name="refundAmount" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0,00" value="${Number(suggestion.amount || 0).toFixed(2)}" required></label>
      <label>Nota (opcional)<input name="note" maxlength="500" placeholder="Motivo do cancelamento"></label>`,
  });
  if (!result) return;
  const { data, form, overlay } = result;
  const submitBtn = form.querySelector('button[type="submit"]');
  const errorEl = form.querySelector('[data-finance-modal-error]');
  const value = Number(String(data.refundAmount || '').replace(',', '.'));
  submitBtn.disabled = true;
  try {
    const out = await api(`/api/admin/user-plans/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ confirm: true, refundAmount: value, note: String(data.note || '').trim() }),
    });
    unmountModal(overlay); toast(out.message); adminDashboard('finance');
  } catch (err) { submitBtn.disabled = false; errorEl.textContent = err.message; }
};
window.editFinanceEntry = async (id) => {
  const entry = (window._financeEntries || []).find(e => String(e.id) === String(id));
  if (!entry) return toast('Lançamento não encontrado nesta tela. Atualize o Financeiro.');
  const locked = entry.status === 'paid';
  const result = await financeFormModal({
    title: 'Editar lançamento',
    intro: locked
      ? 'Lançamento já baixado: valor e data não mudam aqui. Para corrigir, reabra, ajuste e baixe de novo.'
      : 'Ajuste os dados do lançamento. A edição fica auditada e não é sobrescrita pela sincronização da consulta.',
    confirmLabel: 'Salvar alterações',
    fieldsHtml: `
      <label class="span-2">Descrição<input name="description" maxlength="200" required value="${esc(entry.description || '')}"></label>
      <label>Categoria<input name="category" maxlength="80" value="${esc(entry.category || '')}"></label>
      <label>Valor (R$)<input name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0,00" value="${Number(entry.amount || 0).toFixed(2)}" ${locked ? 'disabled' : 'required'}></label>
      <label>Vencimento<input name="dueDate" type="date" value="${esc(String(entry.dueDate || entry.date || '').slice(0, 10))}" ${locked ? 'disabled' : ''}></label>
      <label>Método<select name="paymentMethod">${paymentMethodOptionsHtml(entry.paymentMethod || '')}</select></label>
      ${entry.appointmentId ? '' : `<label class="span-2">Observações<textarea name="observations" rows="2" maxlength="1000">${esc(entry.observations || '')}</textarea></label>`}`,
  });
  if (!result) return;
  const { data, form, overlay } = result;
  const submitBtn = form.querySelector('button[type="submit"]');
  const errorEl = form.querySelector('[data-finance-modal-error]');
  submitBtn.disabled = true;
  try {
    const payload = { description: String(data.description || '').trim(),
      category: String(data.category || '').trim(), paymentMethod: data.paymentMethod || '' };
    if (!locked) {
      payload.amount = Number(String(data.amount || '').replace(',', '.'));
      if (data.dueDate) payload.dueDate = data.dueDate;
    }
    if (!entry.appointmentId) payload.observations = String(data.observations || '');
    const out = await api(`/api/admin/finance-entries/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: JSON.stringify(payload),
    });
    unmountModal(overlay); toast(out.message || 'Lançamento atualizado.'); adminDashboard('finance');
  } catch (err) { submitBtn.disabled = false; errorEl.textContent = err.message; }
};
window.confirmPayment = async (id) => { const reason = await promptModal({ title: 'Confirmar pagamento manualmente', label: 'Motivo/referência (ex.: Pix recebido e conferido)', required: true, confirmLabel: 'Confirmar pagamento' }); if (!reason) return; try { await api(`/api/admin/payments/${id}/confirm`, { method: 'POST', body: JSON.stringify({ reason }) }); toast('Pagamento confirmado.'); adminDashboard('finance'); } catch (e) { toast(e.message); } };
window.deleteFinanceEntry = async (id) => { if (!await confirmModal('Excluir este lançamento manual? Ele sai das listas e relatórios, mas fica rastreável em Status → Cancelados (exclusão lógica auditada).')) return; try { const out = await api(`/api/admin/finance-entries/${id}`, { method: 'DELETE' }); toast(out.message || 'Lançamento cancelado.'); adminState.financeTab='expenses'; adminDashboard('finance'); } catch (e) { toast(e.message); } };
window.makeInvite = async () => {
  try { const out = await api('/api/admin/invites', { method: 'POST', body: JSON.stringify({ role: document.getElementById('inviteRole').value }) });
    document.getElementById('inviteOut').innerHTML = `<strong>Código:</strong> ${esc(out.inviteCode)} <span class="muted">(válido por 7 dias)</span>`; }
  catch (e) { toast(e.message); }
};
window.marketingStatus = async (id, status) => { await api('/api/admin/marketing', { method: 'POST', body: JSON.stringify({ id, status }) }); toast('Status atualizado.'); };
window.marketingFav = async (id, favorite) => { await api('/api/admin/marketing', { method: 'POST', body: JSON.stringify({ id, favorite }) }); adminDashboard('marketing'); };


/* ---------- Empresas parceiras (v85/v86) ----------
   Aba pública factual, painel leve da empresa, convite do funcionário,
   perfil do cliente e aba Empresas do admin. Linguagem sem promoção:
   valores do convênio não aparecem em páginas públicas; ficam somente
   em proposta/contrato, painel da empresa e conta do cliente vinculado. */
const COMPANY_MODEL_OPTIONS = [
  ['full_subsidy', 'Empresa subsidia integralmente'],
  ['copay', 'Coparticipação entre empresa e funcionário'],
  ['employee_pays', 'Funcionário paga integralmente pelo convênio'],
];
function companyModal(html) {
  document.getElementById('companyModal')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay company-modal-overlay';
  overlay.id = 'companyModal';
  overlay.innerHTML = `<div class="modal-card company-modal-card" role="dialog" aria-modal="true">${html}</div>`;
  mountModal(overlay);
  return overlay;
}
function closeCompanyModal() {
  const overlay = document.getElementById('companyModal');
  if (overlay) unmountModal(overlay);
}
window.closeCompanyModal = closeCompanyModal;

views.companies = () => {
  app.innerHTML = `
  <section class="companies-public">
    <div class="page-head">
      <p class="eyebrow">Para empresas</p>
      <h1>Psicologia online para a sua equipe, com sigilo clínico.</h1>
      <p class="lead">A PSI Social oferece convênio para empresas que querem apoiar a saúde mental dos funcionários sem acessar qualquer informação clínica.</p>
      <p class="who-line">Quem atende: <strong>Bruna Rafaela Vieira Rocha</strong>, psicóloga · CRP 04/87168 · sessões online de 50 minutos, em dias úteis, das 8h às 19h, horário de Brasília.</p>
      <div class="row-actions">
        <a class="btn primary btn-lg" href="https://wa.me/5531983969223?text=${encodeURIComponent('Olá! Sou de uma empresa e quero informações sobre o convênio da PSI Social para funcionários.')}" target="_blank" rel="noopener noreferrer">Falar sobre parceria</a>
        <button type="button" class="btn btn-lg" data-nav="login">Já sou empresa parceira</button>
      </div>
    </div>
    <div class="grid company-public-grid">
      <article class="card"><h2>Como funciona</h2>
        <ol class="company-steps">
          <li>A PSI Social cria o login da empresa e define o modelo de subsídio.</li>
          <li>O RH cadastra os funcionários no painel leve da empresa.</li>
          <li>Cada funcionário recebe convite individual por e-mail, cria a própria senha e aceita o consentimento.</li>
          <li>O funcionário agenda online pelo convênio, com limite de 1 consulta por semana e 4 por mês.</li>
        </ol></article>
      <article class="card"><h2>Modelos de parceria</h2>
        <ul class="company-list">
          <li>Empresa subsidia integralmente as sessões dos funcionários.</li>
          <li>Coparticipação: empresa e funcionário compartilham o custo.</li>
          <li>Funcionário paga integralmente pelo convênio da empresa.</li>
        </ul>
        <p class="muted small">As condições comerciais são apresentadas na proposta para a empresa e definidas em contrato. Teto mensal de subsídio pode ser definido em contrato. Familiares indicados pelo funcionário têm conta própria, sem subsídio e sem relatório à empresa.</p></article>
      <article class="card"><h2>Relatório e fatura</h2>
        <ul class="company-list">
          <li>Toda segunda-feira, quando houve utilização na semana anterior, o RH recebe relatório somente com nome, quantidade de sessões e valor do subsídio.</li>
          <li>O boleto do subsídio vai junto, com vencimento em 7 dias. Sem utilização, nenhum relatório é enviado.</li>
          <li>Falta e cancelamento com menos de 24h contam no limite e geram a cobrança prevista.</li>
        </ul></article>
      <article class="card company-privacy-card"><h2>Privacidade clínica</h2>
        <p>A empresa <strong>nunca</strong> recebe conteúdo clínico, diagnóstico, tipo de atendimento, temas tratados ou data/horário detalhado das sessões.</p>
        <p class="muted">O compartilhamento limitado de nome, quantidade e valor depende do consentimento expresso de cada funcionário no aceite do convite.</p></article>
    </div>
    <section class="card whatsapp-contact">
      <div><h2>Quer conversar sobre a sua empresa?</h2>
      <p class="muted">Fale com a PSI Social pelo WhatsApp ${CLINIC_WHATSAPP_DISPLAY} ou pelo e-mail <a href="mailto:administrativo@psisocialonline.com.br">administrativo@psisocialonline.com.br</a>. Atendimento com Bruna Rafaela Vieira Rocha, psicóloga · CRP 04/87168.</p></div>
      ${whatsappLinkHtml('btn whatsapp-btn', 'Falar no WhatsApp')}
    </section>
  </section>`;
};

async function companyPortal() {
  if (!me) return views.login();
  if (me.mustChangePassword) return views.profile();
  if (!isCompanyUi()) return navigateToView(isClientUi() ? 'clientArea' : 'dashboard', { replaceHash: true });
  app.innerHTML = '<section class="card"><h1>Painel da empresa</h1><p class="muted">Carregando…</p></section>';
  let data;
  try { data = await api('/api/company/overview'); }
  catch (e) { app.innerHTML = `<section class="card"><h1>Painel da empresa</h1><p class="error" role="alert">${esc(e.message)}</p></section>`; return; }
  const c = data.company;
  const active = data.employees.filter(e => e.status === 'active').length;
  const pending = data.employees.filter(e => e.status === 'pending_invite').length;
  app.innerHTML = `
  <div class="company-portal">
    <div class="client-area-head">
      <p class="eyebrow">Painel da empresa</p>
      <h1>${esc(c.name)}</h1>
      <p class="muted">${esc(c.modelLabel)} · sessão do convênio ${money(c.price)} · funcionário paga ${money(c.employeeAmount)} · subsídio ${money(c.companyAmount)}${c.monthlyCap !== null && c.monthlyCap !== undefined ? ` · teto mensal ${money(c.monthlyCap)}` : ''}</p>
      <p class="muted small">${esc(data.privacyNote)}</p>
      <div class="row-actions">
        <button type="button" class="btn primary" onclick="openCompanyEmployeeForm()">+ Cadastrar funcionário</button>
        <button type="button" class="btn" data-nav="clientProfile">Minha conta</button>
        <button type="button" class="btn" data-nav="logout">Sair</button>
      </div>
    </div>
    <div class="grid ux-quick-grid company-kpis">
      <article class="card"><span class="muted small">Funcionários ativos</span><strong class="stat">${active}</strong><small class="muted">${pending} aguardando aceite</small></article>
      <article class="card"><span class="muted small">Sessões na semana anterior</span><strong class="stat">${data.usage.totalSessions}</strong><small class="muted">subsídio ${money(data.usage.totalSubsidy)}</small></article>
      <article class="card"><span class="muted small">Subsídio do mês</span><strong class="stat">${money(c.monthSubsidy || 0)}</strong><small class="muted">${c.monthlyCap !== null && c.monthlyCap !== undefined ? `teto ${money(c.monthlyCap)}` : 'sem teto definido'}</small></article>
      <article class="card"><span class="muted small">Faturas pendentes</span><strong class="stat">${c.pendingInvoices || 0}</strong><small class="muted">${money(c.pendingInvoiceAmount || 0)}</small></article>
    </div>
    <section class="card ux-list-card">
      <div class="section-head"><h2>Funcionários cadastrados</h2><span class="muted small">${data.employees.length} registro(s)</span></div>
      <label class="company-search">Buscar funcionário<input id="companyEmployeeSearch" type="search" placeholder="Nome do funcionário" autocomplete="off"></label>
      <div class="list-rows" id="companyEmployeeRows"></div>
    </section>
    <section class="card ux-list-card">
      <div class="section-head"><h2>Utilização da semana anterior</h2>
      <button type="button" class="btn" onclick="companySendReport()">Enviar relatório da semana anterior</button></div>
      <p class="muted small">Somente nome, quantidade de sessões e valor do subsídio. Sem conteúdo clínico, diagnóstico, tipo de atendimento ou data/horário detalhado.</p>
      ${data.usage.rows.length ? `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>Funcionário</th><th>Sessões</th><th>Subsídio</th></tr></thead><tbody>
        ${data.usage.rows.map(r => `<tr><td data-label="Funcionário"><strong>${esc(r.name)}</strong></td><td data-label="Sessões">${r.sessions}</td><td data-label="Subsídio">${money(r.subsidy)}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Nenhuma sessão faturável na semana anterior.</p>'}
    </section>
    <section class="card ux-list-card">
      <h2>Relatórios enviados</h2>
      ${data.reports.length ? `<div class="list-rows">${data.reports.map(r => `<div class="list-row"><div><strong>${fmtDateOnly(r.periodStart)} a ${fmtDateOnly(r.periodEnd)}</strong><span class="muted small">${r.totalSessions} sessão(ões) · subsídio ${money(r.totalSubsidy)} · enviado para ${esc(r.sentTo)}</span></div>${badge(statusLabel(r.status), r.status)}</div>`).join('')}</div>` : '<p class="muted">Nenhum relatório enviado ainda. O relatório semanal é automático.</p>'}
    </section>
    <section class="card ux-list-card">
      <h2>Faturas do subsídio</h2>
      <p class="muted small">Toda segunda-feira, quando houve utilização na semana anterior, o relatório e o boleto do subsídio chegam por e-mail, com vencimento na segunda seguinte. Sem utilização, nenhum e-mail é enviado.</p>
      ${data.invoices.length ? `<div class="list-rows">${data.invoices.map(i => `<div class="list-row"><div><strong>${money(i.amount)}</strong><span class="muted small">Período ${fmtDateOnly(i.periodStart)} a ${fmtDateOnly(i.periodEnd)} · vencimento ${fmtDateOnly(i.dueDate)} · ${i.totalSessions} sessão(ões)${i.status === 'pending' && i.boletoBarcode ? ` · linha digitável ${esc(i.boletoBarcode)}` : ''}${i.status === 'pending' && i.boletoUrl ? ` · <a href="${esc(i.boletoUrl)}" target="_blank" rel="noopener">abrir boleto</a>` : ''}${i.status === 'pending' && i.pixCopyPaste ? ` · Pix copia-e-cola ${esc(i.pixCopyPaste)}` : ''}</span></div>${badge(i.status === 'paid' ? 'Paga' : i.status === 'cancelled' ? 'Cancelada' : 'Pendente', i.status)}</div>`).join('')}</div>` : '<p class="muted">Nenhuma fatura emitida ainda.</p>'}
    </section>
  </div>`;
  const rowsEl = document.getElementById('companyEmployeeRows');
  const renderRows = (q = '') => {
    const term = q.trim().toLowerCase();
    const rows = data.employees.filter(e => !term || `${e.name}`.toLowerCase().includes(term)).slice(0, 100);
    rowsEl.innerHTML = rows.length ? rows.map(e => `
      <div class="list-row company-employee-row">
        <div><strong>${esc(e.name)}</strong> ${badge(statusLabel(e.status), e.status)}
        <span class="muted small">${e.status === 'pending_invite' ? `Convite aguardando aceite${e.inviteExpiresAt ? ` até ${fmtDateOnly(e.inviteExpiresAt)}` : ''}` : 'Dados de contato não são exibidos neste painel.'}</span></div>
        <div class="row-actions">
          ${e.status === 'pending_invite' ? `<button type="button" class="btn" onclick="companyResendInvite('${e.id}')">Reenviar convite</button>` : ''}
          ${e.status === 'active' ? `<button type="button" class="btn danger-outline" onclick="companyEmployeeStatus('${e.id}','inactive')">Desligar do convênio</button>` : ''}
          ${e.status === 'inactive' ? `<button type="button" class="btn" onclick="companyEmployeeStatus('${e.id}','active')">Reenviar convite</button>` : ''}
        </div>
      </div>`).join('') : '<div class="empty-state"><strong>Nenhum funcionário encontrado</strong><p class="muted">Cadastre o primeiro funcionário para enviar o convite individual.</p></div>';
  };
  renderRows();
  document.getElementById('companyEmployeeSearch')?.addEventListener('input', (e) => renderRows(e.target.value));
}
views.companyArea = companyPortal;

window.openCompanyEmployeeForm = () => {
  const overlay = companyModal(`
    <div class="action-modal-head"><p class="eyebrow">Empresa parceira</p><h2>Cadastrar funcionário</h2>
    <p class="muted small">O funcionário recebe convite individual por e-mail, cria ou confirma a própria senha e aceita o consentimento. O benefício só ativa após o aceite.</p></div>
    <form id="companyEmployeeForm" class="form-grid">
      <label class="span-2">Nome completo<input name="name" required maxlength="160" autocomplete="name" placeholder="Nome e sobrenome"></label>
      <label>CPF<input name="cpf" required inputmode="numeric" maxlength="14" placeholder="000.000.000-00"></label>
      <label>Telefone / WhatsApp<input name="phone" required inputmode="tel" maxlength="20" placeholder="(31) 99999-9999"></label>
      <label class="span-2">E-mail do funcionário<input name="email" type="email" required maxlength="160" autocomplete="email" placeholder="funcionario@empresa.com.br"></label>
      <p class="muted small span-2">O CPF é usado para evitar duplicidade e não aparece no painel. A empresa não recebe conteúdo clínico.</p>
      <p class="error small span-2" id="companyEmployeeError" role="alert"></p>
      <div class="modal-actions span-2"><button type="button" class="btn" onclick="closeCompanyModal()">Cancelar</button>
      <button type="submit" class="btn primary">Cadastrar e enviar convite</button></div>
    </form>`);
  const form = overlay.querySelector('#companyEmployeeForm');
  form.elements.cpf.addEventListener('input', (e) => { e.target.value = maskCpfClient(e.target.value); });
  form.elements.phone.addEventListener('input', (e) => { e.target.value = maskPhoneClient(e.target.value); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type="submit"]');
    const errorEl = form.querySelector('#companyEmployeeError');
    btn.disabled = true; btn.textContent = 'Enviando convite…'; errorEl.textContent = '';
    try {
      const out = await api('/api/company/employees', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form).entries())) });
      closeCompanyModal(); toast(out.message); await companyPortal();
    } catch (err) { errorEl.textContent = err.message; btn.disabled = false; btn.textContent = 'Cadastrar e enviar convite'; }
  });
};
window.companyResendInvite = async (id) => {
  if (!await confirmModal('Reenviar convite? O link anterior deixa de valer e um novo link de uso único é enviado ao funcionário.')) return;
  try { const out = await api(`/api/company/employees/${id}/resend-invite`, { method: 'POST', body: JSON.stringify({}) }); toast(out.message); await companyPortal(); }
  catch (e) { toast(e.message); }
};
window.companyEmployeeStatus = async (id, status) => {
  const ok = await confirmModal(status === 'inactive'
    ? 'Desligar este funcionário do convênio? Novos agendamentos pelo convênio e o benefício de familiares ficam inativos. Consultas já confirmadas continuam valendo.'
    : 'Enviar novo convite? O benefício só reativa após o funcionário aceitar novamente o consentimento.', { danger: status === 'inactive', confirmLabel: status === 'inactive' ? 'Desligar' : 'Enviar convite' });
  if (!ok) return;
  try { const out = await api(`/api/company/employees/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }); toast(out.message); await companyPortal(); }
  catch (e) { toast(e.message); }
};
window.companySendReport = async () => {
  if (!await confirmModal('Enviar agora o relatório da semana anterior para o e-mail do RH? Ele contém somente nome, quantidade de sessões e valor do subsídio.')) return;
  try { const out = await api('/api/company/report', { method: 'POST', body: JSON.stringify({}) }); toast(out.message); await companyPortal(); }
  catch (e) { toast(e.message); }
};

async function companyInviteForm(token) {
  app.innerHTML = '<section class="auth-shell"><div class="card auth-card"><h1>Convite da empresa</h1><p class="muted">Validando convite…</p></div></section>';
  let invite;
  try { invite = await api(`/api/company/invite?token=${encodeURIComponent(token)}`); }
  catch (e) {
    app.innerHTML = `<section class="auth-shell"><div class="card auth-card"><p class="eyebrow">PSI Social</p><h1>Convite não está ativo</h1>
    <p class="error" role="alert">${esc(e.message)}</p><p class="muted">Peça ao RH para reenviar o convite individual.</p>
    <button type="button" class="btn primary btn-block" data-nav="home">Voltar ao site</button></div></section>`;
    return;
  }
  app.innerHTML = `<section class="auth-shell"><div class="card auth-card company-invite-card">
    <p class="eyebrow">Convênio com empresa</p>
    <h1>Ative seu benefício, ${esc(invite.name.split(' ')[0])}</h1>
    <p><strong>${esc(invite.companyName)}</strong> cadastrou você no convênio com a PSI Social.</p>
    <p class="muted">Sessão online de 50 minutos com <strong>Bruna Rafaela Vieira Rocha</strong>, psicóloga · CRP 04/87168. Valor do convênio: ${money(invite.price)}. Você paga ${money(invite.employeeAmount)}${invite.companyAmount ? ` e a empresa subsidia ${money(invite.companyAmount)}` : ''}. Limite de 1 consulta por semana e 4 por mês.</p>
    <form id="companyInviteForm">
      <label>E-mail<input value="${esc(invite.email)}" disabled></label>
      ${invite.hasPassword
        ? '<label>Sua senha atual da PSI Social<input name="password" type="password" required autocomplete="current-password" placeholder="Senha da sua conta"></label><p class="muted small">Você já tem conta: confirme a senha para vincular o benefício.</p>'
        : `<label>Crie sua senha<input name="password" type="password" required minlength="10" autocomplete="new-password" placeholder="Mínimo 10 caracteres, com letra e número"></label>
           <label>Confirmar senha<input name="confirmPassword" type="password" required minlength="10" autocomplete="new-password"></label>`}
      <label class="check"><input type="checkbox" name="consent" required><span>${esc(invite.consentText)}</span></label>
      <label class="check"><input type="checkbox" name="termsAccepted" required><span>Li e aceito os <button type="button" class="link-btn" data-open-terms>Termos e a política de privacidade</button>.</span></label>
      <p class="error small" id="companyInviteError" role="alert"></p>
      <button type="submit" class="btn primary btn-block" id="companyInviteSubmit">Aceitar e ativar benefício</button>
      <p class="muted small">Link pessoal, de uso único, válido até ${fmtDateOnly(invite.expiresAt)}. Não compartilhe.</p>
    </form></div></section>`;
  document.getElementById('companyInviteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const btn = document.getElementById('companyInviteSubmit');
    const errorEl = document.getElementById('companyInviteError');
    btn.disabled = true; btn.textContent = 'Ativando…'; errorEl.textContent = '';
    const fd = new FormData(form);
    try {
      const out = await api('/api/company/invite/accept', { method: 'POST', body: JSON.stringify({
        token, password: fd.get('password') || '', confirmPassword: fd.get('confirmPassword') || '',
        consent: fd.has('consent'), termsAccepted: fd.has('termsAccepted'),
      }) });
      me = out.user; renderNav(); toast(out.message); navigateToView('clientArea');
    } catch (err) { errorEl.textContent = err.message; btn.disabled = false; btn.textContent = 'Aceitar e ativar benefício'; }
  });
}
views.companyInvite = companyInviteForm;

async function loadClientCompanyProfile() {
  const host = document.getElementById('clientCompanyProfile');
  if (!host) return;
  let data;
  try { data = await api('/api/client/company'); }
  catch (_) { return; }
  window.__clientCompanyOverview = data;
  const m = data.membership;
  const fb = data.familyBenefit;
  host.innerHTML = `
  <section class="card account-card company-profile-card">
    <p class="eyebrow">Convênio e familiares</p>
    <h2>Empresa vinculada</h2>
    ${m ? `
      <p><strong>${esc(m.companyName)}</strong> · ${esc(m.modelLabel)}</p>
      <p class="muted">Sessão pelo convênio: ${money(m.price)} · você paga ${money(m.employeeAmount)}${m.companyAmount ? ` · empresa subsidia ${money(m.companyAmount)}` : ''}.</p>
      <p class="muted small">Uso do convênio: ${m.usageWeek}/1 nesta semana · ${m.usageMonth}/4 neste mês. Falta e cancelamento com menos de 24h contam no limite.</p>
      <p class="muted small">A empresa recebe somente seu nome, quantidade de sessões e valor do subsídio. Conteúdo clínico nunca é compartilhado.</p>
      <div class="row-actions">
        <button type="button" class="btn primary" onclick="goCorporateBooking()">Agendar pelo convênio</button>
        <button type="button" class="btn danger-outline" onclick="unlinkCompany()">Desvincular empresa</button>
      </div>
      <h3>Familiares vinculados (${data.familyLinks.filter(x => ['pending','active'].includes(x.status)).length}/${data.familyLimit})</h3>
      <p class="muted small">Até 2 familiares com contas próprias. Consulta do familiar: ${money(data.familyPrice)}, sem subsídio e sem relatório à empresa. O benefício termina se você ou a empresa forem desativados.</p>
      ${data.familyLinks.length ? `<div class="list-rows">${data.familyLinks.map(x => `
        <div class="list-row"><div><strong>${esc(x.name)}</strong> ${badge(statusLabel(x.status), x.status)}
        <span class="muted small">${esc(x.email)}${x.status === 'pending' ? ` · código válido até ${fmtDateOnly(x.expiresAt)}` : ''}</span></div>
        ${['pending','active'].includes(x.status) ? `<button type="button" class="btn danger-outline" onclick="revokeFamilyLink('${x.id}')">Encerrar</button>` : ''}</div>`).join('')}</div>` : '<p class="muted small">Nenhum familiar vinculado ainda.</p>'}
      ${data.familyLinks.filter(x => ['pending','active'].includes(x.status)).length < data.familyLimit ? `
      <form id="addFamilyForm" class="form-grid">
        <label>Nome completo do familiar<input name="name" required maxlength="160" placeholder="Nome e sobrenome"></label>
        <label>E-mail do familiar<input name="email" type="email" required maxlength="160" placeholder="familiar@email.com"></label>
        <p class="error small span-2" id="addFamilyError" role="alert"></p>
        <div class="form-actions span-2"><button type="submit" class="btn">Gerar código para familiar</button></div>
      </form>` : ''}
    ` : fb ? `
      <p><strong>Benefício de familiar ativo</strong> · vinculado por ${esc(fb.sponsorName)} (${esc(fb.companyName)}).</p>
      <p class="muted">Sua consulta como familiar vinculado custa ${money(fb.price)}, paga integralmente por você. Sem subsídio e sem relatório à empresa.</p>
      <div class="row-actions"><button type="button" class="btn primary" onclick="goFamilyBooking()">Agendar como familiar</button>
      <button type="button" class="btn danger-outline" onclick="revokeFamilyLink('${fb.id}')">Encerrar benefício</button></div>
    ` : `
      <p class="muted">Nenhuma empresa vinculada. Se a sua empresa é parceira, o RH cadastra você e envia convite individual por e-mail. Se recebeu um código de familiar, aceite abaixo.</p>
      <form id="acceptFamilyForm" class="form-grid">
        <label class="span-2">Código de familiar<input name="code" required maxlength="12" autocomplete="one-time-code" placeholder="Código de 8 caracteres" style="text-transform:uppercase"></label>
        <p class="error small span-2" id="acceptFamilyError" role="alert"></p>
        <div class="form-actions span-2"><button type="submit" class="btn">Aceitar benefício de familiar</button></div>
      </form>
    `}
  </section>`;
  document.getElementById('addFamilyForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const errorEl = document.getElementById('addFamilyError');
    try {
      const out = await api('/api/client/company/family', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form).entries())) });
      const overlay = companyModal(`<div class="action-modal-head"><p class="eyebrow">Familiar vinculado</p><h2>Código gerado</h2>
        <p class="muted">${esc(out.message)}</p></div>
        <p class="company-code-big" aria-label="Código do familiar">${esc(out.familyCode)}</p>
        <p class="muted small">Compartilhe somente com o familiar. Ele entra na própria conta, abre Minha conta e aceita o código. O código aparece uma única vez.</p>
        <div class="modal-actions"><button type="button" class="btn" data-copy-value="${esc(out.familyCode)}">Copiar código</button>
        <button type="button" class="btn primary" onclick="closeCompanyModal()">Entendi</button></div>`);
      overlay.querySelector('[data-copy-value]')?.addEventListener('click', () => window.copyTextValue(out.familyCode));
      await loadClientCompanyProfile();
    } catch (err) { errorEl.textContent = err.message; }
  });
  document.getElementById('acceptFamilyForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = document.getElementById('acceptFamilyError');
    try {
      const out = await api('/api/client/company/family/accept', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
      toast(out.message); await loadClientCompanyProfile();
    } catch (err) { errorEl.textContent = err.message; }
  });
}
window.goCorporateBooking = () => { bookingEntryMode = 'corporate'; bookingEntryRequested = true; navigateToView('clientArea'); };
window.goFamilyBooking = () => { bookingEntryMode = 'family'; bookingEntryRequested = true; navigateToView('clientArea'); };
window.unlinkCompany = async () => {
  if (!await confirmModal('Desvincular da empresa? Novos agendamentos pelo convênio e o benefício dos familiares ficam inativos. Consultas já confirmadas continuam valendo.', { danger: true, confirmLabel: 'Desvincular' })) return;
  try { const out = await api('/api/client/company/unlink', { method: 'POST', body: JSON.stringify({}) }); toast(out.message); await loadClientCompanyProfile(); }
  catch (e) { toast(e.message); }
};
window.revokeFamilyLink = async (id) => {
  if (!await confirmModal('Encerrar este vínculo de familiar? Novos agendamentos pelo benefício ficam inativos; consultas confirmadas continuam valendo.', { danger: true, confirmLabel: 'Encerrar' })) return;
  try { const out = await api(`/api/client/company/family/${id}/revoke`, { method: 'POST', body: JSON.stringify({}) }); toast(out.message); await loadClientCompanyProfile(); }
  catch (e) { toast(e.message); }
};

async function adminCompanies() {
  let data;
  try { data = await api('/api/admin/companies'); }
  catch (e) { return emptyState('Não foi possível carregar empresas', e.message); }
  const canManage = data.canManage;
  return `
  <section class="ux-section" aria-label="Empresas parceiras">
    <div class="grid ux-quick-grid company-kpis">
      <article class="card"><span class="muted small">Empresas ativas</span><strong class="stat">${data.companies.filter(c => c.status === 'active').length}</strong></article>
      <article class="card"><span class="muted small">Funcionários ativos</span><strong class="stat">${data.companies.reduce((s,c)=>s+(c.activeEmployees||0),0)}</strong></article>
      <article class="card"><span class="muted small">Subsídio do mês</span><strong class="stat">${money(data.companies.reduce((s,c)=>s+(c.monthSubsidy||0),0))}</strong></article>
      <article class="card"><span class="muted small">Faturas pendentes</span><strong class="stat">${data.companies.reduce((s,c)=>s+(c.pendingInvoices||0),0)}</strong><small class="muted">${money(data.companies.reduce((s,c)=>s+(c.pendingInvoiceAmount||0),0))}</small></article>
    </div>
    <section class="card ux-list-card">
      <div class="section-head"><h2>Empresas conveniadas</h2>
      <div class="row-actions">${canManage ? '<button type="button" class="btn primary" onclick="openCompanyForm()">+ Nova empresa</button>' : ''}
      <button type="button" class="btn" onclick="adminRunCompanyJobs()">Processar relatórios/faturas</button></div></div>
      <p class="muted small">Empresa tem login próprio e cadastra funcionários. Relatório semanal e fatura quinzenal são automáticos. Conteúdo clínico nunca é compartilhado.</p>
      <label class="company-search">Buscar empresa<input id="adminCompanySearch" type="search" placeholder="Nome, CNPJ ou RH" autocomplete="off" oninput="filterAdminCompanies(this.value)"></label>
      <div class="list-rows" id="adminCompanyRows">
      ${data.companies.length ? data.companies.map(c => `
        <div class="list-row company-admin-row" data-company-search="${esc(`${c.name} ${c.cnpj} ${c.hrName} ${c.hrEmail}`.toLowerCase())}">
          <div><strong>${esc(c.name)}</strong> ${badge(statusLabel(c.status), c.status)}
          <span class="muted small">${esc(c.cnpj || 'CNPJ não informado')} · RH: ${esc(c.hrName || '—')} · ${esc(c.hrEmail)}</span>
          <span class="muted small">${esc(c.modelLabel)} · ${c.activeEmployees} funcionário(s) ativo(s) · subsídio do mês ${money(c.monthSubsidy || 0)}${c.monthlyCap !== null && c.monthlyCap !== undefined ? ` / teto ${money(c.monthlyCap)}` : ''} · ${c.pendingInvoices} fatura(s) pendente(s)</span></div>
          <div class="row-actions"><button type="button" class="btn" onclick="openCompanyDetail('${c.id}')">Detalhes</button></div>
        </div>`).join('') : '<div class="empty-state"><strong>Nenhuma empresa ainda</strong><p class="muted">Cadastre a primeira empresa parceira para criar o login e definir o modelo de subsídio.</p></div>'}
      </div>
    </section>
  </section>`;
}
window.filterAdminCompanies = (q) => {
  const term = String(q || '').trim().toLowerCase();
  document.querySelectorAll('[data-company-search]').forEach(row => {
    row.hidden = Boolean(term) && !row.dataset.companySearch.includes(term);
  });
};
window.adminRunCompanyJobs = async () => {
  if (!await confirmModal('Processar agora relatórios semanais e faturas quinzenais vencidas? O processo é idempotente e não duplica envios do mesmo período.')) return;
  try { const out = await api('/api/admin/companies/run-jobs', { method: 'POST', body: JSON.stringify({}) }); toast(out.message); adminDashboard('companies'); }
  catch (e) { toast(e.message); }
};
function companyFormHtml(company = null) {
  const c = company || {};
  return `<div class="action-modal-head"><p class="eyebrow">Empresas parceiras</p>
    <h2>${company ? 'Editar empresa' : 'Nova empresa'}</h2>
    <p class="muted small">Condições do convênio definidas em proposta e contrato. A empresa recebe login próprio para cadastrar funcionários e acompanhar nome, quantidade e valor. Sem conteúdo clínico.</p></div>
  <form id="companyForm" class="form-grid">
    <label class="span-2">Nome da empresa<input name="name" required maxlength="160" value="${esc(c.name || '')}" placeholder="Razão social ou nome fantasia"></label>
    <label>CNPJ<input name="cnpj" inputmode="numeric" maxlength="18" value="${esc(c.cnpj || '')}" placeholder="00.000.000/0001-00"></label>
    <label>Nome do RH<input name="hrName" maxlength="120" value="${esc(c.hrName || '')}" placeholder="Responsável no RH"></label>
    <label>E-mail do RH (relatórios/faturas)<input name="hrEmail" type="email" required maxlength="160" value="${esc(c.hrEmail || '')}" placeholder="rh@empresa.com.br"></label>
    <label>Telefone do RH<input name="hrPhone" inputmode="tel" maxlength="20" value="${esc(c.hrPhone || '')}" placeholder="(31) 99999-9999"></label>
    <label class="span-2">Modelo de subsídio<select name="model">${COMPANY_MODEL_OPTIONS.map(([v,l]) => `<option value="${v}" ${c.model === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>Teto mensal de subsídio (R$)<input name="monthlyCap" type="number" min="0" step="0.01" value="${c.monthlyCap ?? ''}" placeholder="Vazio = sem teto"></label>
    <p class="muted small span-2">Endereço da empresa (sacado do boleto semanal — obrigatório para emitir o boleto):</p>
    <label>CEP<input name="zipCode" inputmode="numeric" maxlength="9" value="${esc(c.address?.zipCode || '')}" placeholder="00000-000"></label>
    <label>Rua/avenida<input name="streetName" maxlength="160" value="${esc(c.address?.streetName || '')}"></label>
    <label>Número<input name="streetNumber" maxlength="20" value="${esc(c.address?.streetNumber || '')}"></label>
    <label>Bairro<input name="neighborhood" maxlength="120" value="${esc(c.address?.neighborhood || '')}"></label>
    <label>Cidade<input name="city" maxlength="120" value="${esc(c.address?.city || '')}"></label>
    <label>UF<input name="federalUnit" maxlength="2" value="${esc(c.address?.federalUnit || '')}" placeholder="MG"></label>
    ${company ? `<p class="muted small">Login da empresa: <strong>${esc(c.loginEmail || '—')}</strong>. Para trocar a senha, use “Redefinir senha” nos detalhes.</p>`
      : `<label>E-mail de login da empresa<input name="loginEmail" type="email" required maxlength="160" placeholder="rh@empresa.com.br"></label>
         <label class="span-2">Senha temporária da empresa<input name="temporaryPassword" type="password" required minlength="10" autocomplete="new-password" placeholder="Mínimo 10 caracteres, com letra e número"></label>
         <p class="muted small span-2">Informe a senha temporária ao RH por canal seguro. No primeiro acesso, o sistema exige a troca.</p>`}
    <label class="check span-2"><input type="checkbox" name="codeEnabled" ${c.codeEnabled ? 'checked' : ''}><span>Permitir código genérico de vínculo (opcional, desligado por padrão). O fluxo principal é cadastro pelo RH com convite individual.</span></label>
    <p class="error small span-2" id="companyFormError" role="alert"></p>
    <div class="modal-actions span-2"><button type="button" class="btn" onclick="closeCompanyModal()">Cancelar</button>
    <button type="submit" class="btn primary">${company ? 'Salvar alterações' : 'Cadastrar empresa'}</button></div>
  </form>`;
}
window.openCompanyForm = (company = null) => {
  const overlay = companyModal(companyFormHtml(company));
  const form = overlay.querySelector('#companyForm');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const payload = Object.fromEntries(fd.entries());
    payload.codeEnabled = fd.has('codeEnabled');
    if (payload.monthlyCap === '') payload.monthlyCap = null;
    const btn = form.querySelector('[type="submit"]');
    const errorEl = form.querySelector('#companyFormError');
    btn.disabled = true; errorEl.textContent = '';
    try {
      const out = company
        ? await api(`/api/admin/companies/${company.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
        : await api('/api/admin/companies', { method: 'POST', body: JSON.stringify(payload) });
      closeCompanyModal(); toast(out.message);
      if (!company && out.companyCode) {
        companyModal(`<div class="action-modal-head"><p class="eyebrow">Empresa cadastrada</p><h2>Código genérico ativado</h2>
          <p class="muted">Entregue somente ao RH. O código aparece uma única vez.</p></div>
          <p class="company-code-big">${esc(out.companyCode)}</p>
          <div class="modal-actions"><button type="button" class="btn primary" onclick="closeCompanyModal()">Entendi</button></div>`);
      }
      adminDashboard('companies');
    } catch (err) { errorEl.textContent = err.message; btn.disabled = false; }
  });
};
window.openCompanyDetail = async (id) => {
  const overlay = companyModal('<div class="action-modal-head"><h2>Empresa</h2><p class="muted">Carregando…</p></div>');
  let data;
  try { data = await api(`/api/admin/companies/${id}`); }
  catch (e) { overlay.querySelector('.company-modal-card').innerHTML = `<h2>Empresa</h2><p class="error" role="alert">${esc(e.message)}</p><div class="modal-actions"><button type="button" class="btn" onclick="closeCompanyModal()">Fechar</button></div>`; return; }
  const c = data.company;
  const canManage = hasRoleUi('administrador_geral');
  overlay.querySelector('.company-modal-card').innerHTML = `
    <div class="action-modal-head"><p class="eyebrow">Empresa parceira</p><h2>${esc(c.name)}</h2>
    <p class="muted small">${esc(c.cnpj || 'CNPJ não informado')} · RH ${esc(c.hrName || '—')} · ${esc(c.hrEmail)}${c.hrPhone ? ` · ${esc(fmtPhone(c.hrPhone))}` : ''}</p>
    <p class="muted small">${esc(c.modelLabel)} · funcionário paga ${money(c.employeeAmount)} · subsídio ${money(c.companyAmount)} · login ${esc(c.loginEmail || '—')} · código genérico ${c.codeEnabled ? `ativado (${esc(c.codeHint)})` : 'desligado'}</p></div>
    <div class="row-actions company-detail-actions">
      ${canManage ? `<button type="button" class="btn" id="companyEditBtn">Editar</button>
      <button type="button" class="btn" id="companyResetPasswordBtn">Redefinir senha</button>
      ${c.codeEnabled ? '<button type="button" class="btn" id="companyRotateCodeBtn">Rotacionar código</button>' : ''}
      <button type="button" class="btn ${c.status === 'active' ? 'danger-outline' : ''}" id="companyStatusBtn">${c.status === 'active' ? 'Desativar empresa' : 'Reativar empresa'}</button>` : ''}
      <button type="button" class="btn" id="companyReportBtn">Enviar relatório semanal</button>
      <button type="button" class="btn" id="companyInvoiceBtn">Gerar fatura do período</button>
    </div>
    <h3>Funcionários (${data.members.length})</h3>
    ${data.members.length ? `<div class="list-rows company-detail-list">${data.members.map(m => `
      <div class="list-row"><div><strong>${esc(m.name)}</strong> ${badge(statusLabel(m.status), m.status)}
      <span class="muted small">${esc(m.email)} · uso ${m.usageWeek}/1 semana · ${m.usageMonth}/4 mês</span></div>
      ${canManage && m.status === 'active' ? `<button type="button" class="btn danger-outline" data-member-status="${m.id}" data-next-status="inactive">Desativar</button>` : ''}
      ${canManage && m.status === 'inactive' ? `<button type="button" class="btn" data-member-status="${m.id}" data-next-status="active">Reativar</button>` : ''}
      </div>`).join('')}</div>` : '<p class="muted small">Nenhum funcionário cadastrado ainda. A empresa cadastra pelo painel dela.</p>'}
    <h3>Faturas</h3>
    ${data.invoices.length ? `<div class="list-rows company-detail-list">${data.invoices.map(i => `<div class="list-row"><div><strong>${money(i.amount)}</strong><span class="muted small">${fmtDateOnly(i.periodStart)} a ${fmtDateOnly(i.periodEnd)} · vencimento ${fmtDateOnly(i.dueDate)}</span></div>${badge(i.status === 'paid' ? 'Paga' : i.status === 'cancelled' ? 'Cancelada' : 'Pendente', i.status)}</div>`).join('')}</div>` : '<p class="muted small">Nenhuma fatura emitida.</p>'}
    <h3>Relatórios</h3>
    ${data.reports.length ? `<div class="list-rows company-detail-list">${data.reports.map(r => `<div class="list-row"><div><strong>${fmtDateOnly(r.periodStart)} a ${fmtDateOnly(r.periodEnd)}</strong><span class="muted small">${r.totalSessions} sessão(ões) · ${money(r.totalSubsidy)} · ${esc(r.sentTo)}</span></div>${badge(statusLabel(r.status), r.status)}</div>`).join('')}</div>` : '<p class="muted small">Nenhum relatório enviado.</p>'}
    <p class="error small" id="companyDetailError" role="alert"></p>
    <div class="modal-actions"><button type="button" class="btn primary" onclick="closeCompanyModal()">Fechar</button></div>`;
  const errorEl = overlay.querySelector('#companyDetailError');
  const run = async (fn) => { try { await fn(); } catch (e) { errorEl.textContent = e.message; } };
  overlay.querySelector('#companyEditBtn')?.addEventListener('click', () => window.openCompanyForm(c));
  overlay.querySelector('#companyStatusBtn')?.addEventListener('click', () => run(async () => {
    const next = c.status === 'active' ? 'inactive' : 'active';
    if (!await confirmModal(next === 'inactive' ? 'Desativar esta empresa? Login, novos agendamentos pelo convênio e benefício de familiares ficam inativos. Consultas confirmadas continuam valendo.' : 'Reativar esta empresa?', { danger: next === 'inactive' })) return;
    const out = await api(`/api/admin/companies/${c.id}/status`, { method: 'POST', body: JSON.stringify({ status: next }) });
    toast(out.message); closeCompanyModal(); adminDashboard('companies');
  }));
  overlay.querySelector('#companyRotateCodeBtn')?.addEventListener('click', () => run(async () => {
    if (!await confirmModal('Rotacionar o código genérico? O código antigo deixa de valer; vínculos existentes continuam.')) return;
    const out = await api(`/api/admin/companies/${c.id}/rotate-code`, { method: 'POST', body: JSON.stringify({}) });
    companyModal(`<div class="action-modal-head"><p class="eyebrow">Código rotacionado</p><h2>Novo código</h2><p class="muted">${esc(out.message)}</p></div>
      <p class="company-code-big">${esc(out.companyCode)}</p>
      <div class="modal-actions"><button type="button" class="btn primary" onclick="closeCompanyModal()">Entendi</button></div>`);
  }));
  overlay.querySelector('#companyResetPasswordBtn')?.addEventListener('click', () => run(async () => {
    const password = await promptModal({ title: 'Redefinir senha da empresa', label: 'Nova senha temporária (mínimo 10 caracteres, com letra e número). Informe ao RH por canal seguro.', inputType: 'password', required: true, confirmLabel: 'Redefinir' });
    if (!password) return;
    const out = await api(`/api/admin/companies/${c.id}/reset-login-password`, { method: 'POST', body: JSON.stringify({ temporaryPassword: password }) });
    toast(out.message);
  }));
  overlay.querySelector('#companyReportBtn')?.addEventListener('click', () => run(async () => {
    const out = await api(`/api/admin/companies/${c.id}/report`, { method: 'POST', body: JSON.stringify({ force: true }) });
    toast(out.message); window.openCompanyDetail(c.id);
  }));
  overlay.querySelector('#companyInvoiceBtn')?.addEventListener('click', () => run(async () => {
    const out = await api(`/api/admin/companies/${c.id}/invoice`, { method: 'POST', body: JSON.stringify({}) });
    toast(out.message); window.openCompanyDetail(c.id);
  }));
  overlay.querySelectorAll('[data-member-status]').forEach(btn => btn.addEventListener('click', () => run(async () => {
    const next = btn.dataset.nextStatus;
    if (!await confirmModal(next === 'inactive' ? 'Desativar este funcionário no convênio?' : 'Reativar este funcionário no convênio?', { danger: next === 'inactive' })) return;
    const out = await api(`/api/admin/companies/${c.id}/members/${btn.dataset.memberStatus}/status`, { method: 'POST', body: JSON.stringify({ status: next }) });
    toast(out.message); window.openCompanyDetail(c.id);
  })));
};


(async () => {
  try {
    pub = await api('/api/public');
    me = (await api('/api/me')).user;
  } catch (err) {
    app.innerHTML = `<section class="card auth-card" role="alert"><h1>Não foi possível carregar agora</h1>
      <p class="muted">${esc(err.message || 'Tente novamente em instantes.')}</p>
      <p class="muted small">Quem atende: Bruna Rafaela Vieira Rocha, psicóloga · CRP 04/87168. Em emergência, ligue CVV 188.</p>
      <button type="button" class="btn primary btn-block" onclick="location.reload()">Tentar novamente</button></section>`;
    return;
  }
  renderNav();
  appReady = true;
  if (!panelRouteFromHash()) sendFunnelEvent('visit');
  const returnParams = new URLSearchParams(location.search);
  const q = returnParams.get('pagamento');
  if (q) {
    const pid = returnParams.get('pid'); const rt = returnParams.get('rt');
    history.replaceState(null, '', location.pathname + location.hash);
    if (pid && rt) {
      api('/api/public/payment-return', { method: 'POST', body: JSON.stringify({ paymentId: pid, token: rt }) })
        .then(out => { toast(out.message || 'Retorno do pagamento recebido. Confira seu e-mail; não pague duas vezes.'); if (me && isPureClientUi()) views.clientArea(); })
        .catch(err => toast(err.message || 'Retorno do pagamento recebido. Confira seu e-mail; não pague duas vezes.'));
    } else {
      toast('Retorno do pagamento recebido. Estamos conferindo a confirmação; confira seu e-mail e não pague novamente sem falar com a clínica.');
    }
  }
  const activationToken = new URLSearchParams(location.search).get('ativar');
  const companyInviteToken = new URLSearchParams(location.search).get('empresaConvite');
  if (activationToken || companyInviteToken) history.replaceState(null, '', location.pathname + location.hash); // token fora da URL/histórico
  const initialView = viewFromHash();
  const panel = panelRouteFromHash();
  if (companyInviteToken) companyInviteForm(companyInviteToken);
  else if (activationToken) activateForm(activationToken);
  else if (panel && !me) { setPanelMode(true); currentView = 'login'; setViewTitle('login'); views.login(); }
  else if (panel && !isStaff()) navigateToView(isClientUi() ? 'clientArea' : 'dashboard');
  else if (panel && me.mustChangePassword) navigateToView('profile', { updateHash: false });
  else if (panel) navigateToView(panel.view, { updateHash: false, panelTab: panel.tab });
  else if (me && me.mustChangePassword) navigateToView('profile');
  else if (me && initialView && ['login', 'register', 'forgot'].includes(initialView)) navigateToView(isCompanyUi() ? 'companyArea' : isStaff() ? 'dashboard' : 'clientArea');
  else navigateToView(initialView || 'home', { updateHash: false });
})();
