import { afterEach, describe, expect, it } from 'vitest';
import {
  addMessage,
  historyForApi,
  loadChat,
  MAX_MESSAGES,
  MAX_TEXT,
  patchMessage,
  proposalKind,
  saveChat,
  validProposal,
} from './chat.js';

const proposal = {
  businessId: '6b172cea8dd824d6b0d4f6bb',
  startsAt: '2026-12-08T12:00:00.000Z',
  day: '2026-12-08',
  time: '09:00',
};

describe('historial para la API', () => {
  it('manda solo rol y texto, sin propuestas ni estados de la tarjeta', () => {
    const messages = [
      { id: 1, role: 'user', text: 'Quiero un turno' },
      { id: 2, role: 'model', text: 'Confirmalo', proposal, booking: { status: 'done' } },
      { id: 3, role: 'user', text: 'Gracias' },
    ];
    expect(historyForApi(messages)).toEqual([
      { role: 'user', text: 'Quiero un turno' },
      { role: 'model', text: 'Confirmalo' },
      { role: 'user', text: 'Gracias' },
    ]);
  });

  it(`manda como mucho los últimos ${MAX_MESSAGES} mensajes`, () => {
    const messages = Array.from({ length: MAX_MESSAGES + 5 }, (_, i) => ({
      id: i,
      role: i % 2 === 0 ? 'user' : 'model',
      text: `m${i}`,
    }));
    const history = historyForApi(messages);
    expect(history).toHaveLength(MAX_MESSAGES);
    expect(history.at(-1).text).toBe(`m${MAX_MESSAGES + 4}`);
  });

  it('recorta los textos al máximo que acepta el servidor', () => {
    const [message] = historyForApi([{ id: 1, role: 'model', text: 'a'.repeat(MAX_TEXT + 10) }]);
    expect(message.text).toHaveLength(MAX_TEXT);
  });
});

describe('cambios en la lista de mensajes', () => {
  it('agrega y modifica sin tocar la lista original', () => {
    const original = [{ id: 1, role: 'user', text: 'Hola' }];
    const added = addMessage(original, { role: 'model', text: 'Buenas' });
    expect(original).toHaveLength(1);
    expect(added).toHaveLength(2);
    expect(added[1].id).not.toBe(added[0].id);

    const patched = patchMessage(added, added[1].id, { booking: { status: 'busy' } });
    expect(added[1].booking).toBeUndefined();
    expect(patched[1]).toMatchObject({ text: 'Buenas', booking: { status: 'busy' } });
  });
});

describe('propuestas del servidor', () => {
  it('acepta una propuesta bien formada', () => {
    expect(validProposal(proposal)).toBe(true);
  });

  it('rechaza propuestas incompletas o con formato raro', () => {
    expect(validProposal(null)).toBe(false);
    expect(validProposal({ ...proposal, day: 'mañana' })).toBe(false);
    expect(validProposal({ ...proposal, time: '9' })).toBe(false);
    expect(validProposal({ ...proposal, startsAt: 'no' })).toBe(false);
    expect(validProposal({ ...proposal, businessId: '' })).toBe(false);
  });

  const bookingId = '6b172cea8dd824d6b0d4f6cc';
  const cancel = { ...proposal, kind: 'cancel', bookingId };
  const reschedule = { ...proposal, kind: 'reschedule', bookingId, from: { day: '2026-12-07', time: '10:00', startsAt: '2026-12-07T13:00:00.000Z' } };

  it('las propuestas sin tipo son de reservar, como las que mandaba el servidor antes', () => {
    expect(proposalKind(proposal)).toBe('book');
    expect(proposalKind(cancel)).toBe('cancel');
    expect(validProposal({ ...proposal, kind: 'book' })).toBe(true);
  });

  it('acepta cancelar y cambiar solo con el id del turno, y cambiar con el horario anterior', () => {
    expect(validProposal(cancel)).toBe(true);
    expect(validProposal(reschedule)).toBe(true);
    expect(validProposal({ ...cancel, bookingId: undefined })).toBe(false);
    expect(validProposal({ ...cancel, bookingId: 'el de mañana' })).toBe(false);
    expect(validProposal({ ...reschedule, from: undefined })).toBe(false);
    expect(validProposal({ ...reschedule, from: { ...reschedule.from, time: 'temprano' } })).toBe(false);
    expect(validProposal({ ...reschedule, from: { ...reschedule.from, startsAt: 'ayer' } })).toBe(false);
  });

  it('rechaza un tipo desconocido', () => {
    expect(validProposal({ ...cancel, kind: 'borrar' })).toBe(false);
  });
});

describe('conversación guardada en la pestaña', () => {
  afterEach(() => sessionStorage.clear());

  it('guarda y recupera la conversación de cada negocio por separado', () => {
    const messages = [{ id: 1, role: 'user', text: 'Hola' }];
    saveChat('barberia', messages);
    expect(loadChat('barberia')).toEqual(messages);
    expect(loadChat('cancha')).toEqual([]);
  });

  it('una tarjeta que quedó "reservando" vuelve a su estado inicial al recargar', () => {
    saveChat('barberia', [{ id: 1, role: 'model', text: 'Listo', proposal, booking: { status: 'busy' } }]);
    expect(loadChat('barberia')[0].booking).toBeUndefined();
  });

  it('descarta datos guardados rotos o con forma inesperada', () => {
    sessionStorage.setItem('tl_chat_barberia', '{roto');
    expect(loadChat('barberia')).toEqual([]);
    sessionStorage.setItem('tl_chat_barberia', JSON.stringify([{ role: 'sistema', text: 'x' }, { role: 'user' }]));
    expect(loadChat('barberia')).toEqual([]);
    sessionStorage.setItem(
      'tl_chat_barberia',
      JSON.stringify([{ id: 1, role: 'model', text: 'ok', proposal: { day: 'x' } }]),
    );
    expect(loadChat('barberia')).toEqual([{ id: 1, role: 'model', text: 'ok' }]);
  });
});
