import { expect } from 'chai';
import * as sinon from 'sinon';
import { ModbusService } from '../../src/modules/collect-data/modbus.service';
import { PowerState, PowerStateService } from '../../src/modules/collect-data/power-state.service';

/** Serial client stub: a stalled adapter times out until the port is reopened. */
class FakeClient {
    isOpen = false;
    opens = 0;
    meterPowered = true;
    adapterStalled = false;
    crcErrors = 0;
    openFails = false;

    connectRTUBuffered() {
        if (this.openFails) {
            return Promise.reject(new Error('No such file or directory'));
        }
        this.opens++;
        this.isOpen = true;
        this.adapterStalled = false;
        return Promise.resolve();
    }
    setID() {}
    setTimeout() {}
    close(callback?: () => void) {
        this.isOpen = false;
        callback?.();
    }
    readHoldingRegisters(address: number, length: number) {
        if (this.adapterStalled || !this.meterPowered) {
            return new Promise((_, reject) =>
                setTimeout(
                    () => reject({ name: 'TransactionTimedOutError', errno: 'ETIMEDOUT' }),
                    990,
                ),
            );
        }
        if (this.crcErrors > 0) {
            this.crcErrors--;
            return Promise.reject(new Error('CRC error'));
        }
        const buf = Buffer.alloc(length * 2);
        if (address === 0x2000) {
            buf.writeFloatBE(230, 0);
        }
        return Promise.resolve({
            data: Array.from({ length }, (_, i) => buf.readUInt16BE(i * 2)),
        });
    }
}

describe('ModbusService', () => {
    let clock: sinon.SinonFakeTimers;
    let client: FakeClient;
    let logger: any;
    let modbus: ModbusService;
    let power: PowerStateService;
    let states: PowerState[];
    let checkTimer: NodeJS.Timeout;

    beforeEach(async () => {
        clock = sinon.useFakeTimers({ now: new Date('2026-12-22T10:00:00Z') });
        logger = {
            info: sinon.stub(),
            warn: sinon.stub(),
            error: sinon.stub(),
            debug: sinon.stub(),
        };
        client = new FakeClient();
        modbus = new ModbusService(logger);
        (modbus as any).client = client;
        power = new PowerStateService(logger, modbus, {} as any, { isDevEnvironment: true } as any);
        states = [];
        power.stateChanges.subscribe((change) => states.push(change.state));
        modbus.init('/dev/ttyUSB0', 9600, 1, (data) => power.processReading(data.voltage));
        checkTimer = setInterval(() => power.check(), 1000);
        await clock.tickAsync(10000);
        expect(states).to.deep.equal([PowerState.On]);
    });

    afterEach(() => {
        clearInterval(checkTimer);
        modbus.close();
        clock.restore();
    });

    it('recovers a stalled USB adapter without reporting an outage', async () => {
        client.adapterStalled = true;
        await clock.tickAsync(30000);
        expect(client.opens).to.equal(2);
        expect(states).to.deep.equal([PowerState.On]);
    });

    it('does not report an outage when the first reply after reopening is damaged', async () => {
        client.adapterStalled = true;
        client.crcErrors = 1;
        await clock.tickAsync(30000);
        expect(client.crcErrors).to.equal(0);
        expect(states).to.deep.equal([PowerState.On]);
    });

    it('reports a real outage within 8 seconds and then the restored power', async () => {
        client.meterPowered = false;
        await clock.tickAsync(8000);
        expect(states).to.deep.equal([PowerState.On, PowerState.Off]);

        client.meterPowered = true;
        await clock.tickAsync(6000);
        expect(states).to.deep.equal([PowerState.On, PowerState.Off, PowerState.On]);
    });

    it('sees the restored power even if the adapter stalled during the outage', async () => {
        client.meterPowered = false;
        await clock.tickAsync(10000);
        client.adapterStalled = true;
        client.meterPowered = true;
        await clock.tickAsync(70000);
        expect(power.currentState).to.equal(PowerState.On);
    });

    it('does not flood the log during a long outage', async () => {
        client.meterPowered = false;
        await clock.tickAsync(10000);
        const count = () => logger.info.callCount + logger.warn.callCount + logger.error.callCount;
        const before = count();
        await clock.tickAsync(3600000);
        expect(client.opens).to.be.greaterThan(50);
        expect(count()).to.equal(before);
    });

    it('does not report an outage when the port cannot be reopened', async () => {
        client.adapterStalled = true;
        client.openFails = true;
        await clock.tickAsync(60000);
        expect(modbus.isPortHealthy()).to.be.false;
        expect(states).to.deep.equal([PowerState.On]);
    });

    it('stays closed after close()', async () => {
        client.meterPowered = false;
        await clock.tickAsync(1500);
        modbus.close();
        await clock.tickAsync(10000);
        expect(client.isOpen).to.be.false;
    });
});
