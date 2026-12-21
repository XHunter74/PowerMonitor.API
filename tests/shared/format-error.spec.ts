import { expect } from 'chai';
import { formatError } from '../../src/shared/utils/utils';

describe('formatError', () => {
    it('formats modbus-serial plain error objects', () => {
        const TransactionTimedOutError = function (this: any) {
            this.name = 'TransactionTimedOutError';
            this.message = 'Timed out';
            this.errno = 'ETIMEDOUT';
        } as any;
        const err = new TransactionTimedOutError();
        expect(`${err}`).to.equal('[object Object]');
        expect(formatError(err)).to.equal('TransactionTimedOutError: Timed out (ETIMEDOUT)');
    });

    it('formats Error instances', () => {
        expect(formatError(new Error('Port not open'))).to.equal('Error: Port not open');
    });

    it('formats objects with only errno', () => {
        expect(formatError({ errno: 'ECONNREFUSED' })).to.equal('ECONNREFUSED');
    });

    it('falls back to JSON for other objects', () => {
        expect(formatError({ code: 5 })).to.equal('{"code":5}');
    });

    it('formats primitives', () => {
        expect(formatError('boom')).to.equal('boom');
        expect(formatError(undefined)).to.equal('undefined');
    });
});
