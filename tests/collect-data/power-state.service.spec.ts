import { expect } from 'chai';
import * as sinon from 'sinon';
import {
    formatDuration,
    PowerState,
    PowerStateChange,
    PowerStateService,
} from '../../src/modules/collect-data/power-state.service';
import { Constants } from '../../src/config/constants';

describe('PowerStateService', () => {
    let service: PowerStateService;
    let logger: any;
    let modbus: any;
    let telegram: any;
    let config: any;
    let changes: PowerStateChange[];

    const t0 = new Date('2026-12-21T10:00:00.000Z').getTime();
    const at = (ms: number) => new Date(t0 + ms);

    const powerOn = (startMs = 0) => {
        for (let i = 0; i < Constants.PowerRestoreReadings; i++) {
            service.processReading(230, at(startMs + i * 1000));
        }
    };

    beforeEach(() => {
        logger = { info: sinon.stub(), debug: sinon.stub(), error: sinon.stub() };
        modbus = {
            isPortHealthy: sinon.stub().returns(true),
            getSilentSince: sinon.stub().returns(at(0)),
        };
        telegram = { sendTelegramMessage: sinon.stub().resolves() };
        config = { isDevEnvironment: false };
        service = new PowerStateService(logger, modbus, telegram, config);
        changes = [];
        service.stateChanges.subscribe((c) => changes.push(c));
    });

    afterEach(() => {
        sinon.restore();
    });

    it('starts in unknown state', () => {
        expect(service.currentState).to.equal(PowerState.Unknown);
        expect(service.isPowerOff).to.be.false;
    });

    it('switches on after the required number of valid readings', () => {
        service.processReading(230, at(0));
        service.processReading(230, at(1000));
        expect(service.currentState).to.equal(PowerState.Unknown);
        service.processReading(230, at(2000));
        expect(service.currentState).to.equal(PowerState.On);
        expect(changes).to.have.length(1);
        expect(changes[0].previous).to.equal(PowerState.Unknown);
        expect(changes[0].at.getTime()).to.equal(t0);
    });

    it('ignores readings below the minimal voltage and restarts the streak', () => {
        service.processReading(230, at(0));
        service.processReading(230, at(1000));
        service.processReading(0, at(2000));
        service.processReading(230, at(3000));
        expect(service.currentState).to.equal(PowerState.Unknown);
    });

    it('switches off when the meter is silent for the outage timeout', () => {
        powerOn();
        service.check(at(2000 + Constants.PowerOutageTimeout - 1));
        expect(service.currentState).to.equal(PowerState.On);
        service.check(at(2000 + Constants.PowerOutageTimeout));
        expect(service.currentState).to.equal(PowerState.Off);
        expect(service.isPowerOff).to.be.true;
        const change = changes[changes.length - 1];
        expect(change.previous).to.equal(PowerState.On);
        // The outage starts at the last valid reply, not at the detection time
        expect(change.at.getTime()).to.equal(t0 + 2000);
        expect(telegram.sendTelegramMessage.calledOnceWithMatch('outage')).to.be.true;
    });

    it('does not switch off while the serial port is unhealthy', () => {
        powerOn();
        modbus.isPortHealthy.returns(false);
        service.check(at(60000));
        expect(service.currentState).to.equal(PowerState.On);
    });

    it('does not switch off until the silence is confirmed on a reopened port', () => {
        powerOn();
        modbus.getSilentSince.returns(null);
        service.check(at(60000));
        expect(service.currentState).to.equal(PowerState.On);

        modbus.getSilentSince.returns(at(60000));
        service.check(at(60000 + Constants.ReopenedPortSilence - 1));
        expect(service.currentState).to.equal(PowerState.On);
        service.check(at(60000 + Constants.ReopenedPortSilence));
        expect(service.currentState).to.equal(PowerState.Off);
        expect(changes[changes.length - 1].at.getTime()).to.equal(t0 + 2000);
    });

    it('switches off when the meter replies with a too low voltage', () => {
        powerOn();
        modbus.getSilentSince.returns(null);
        service.processReading(0, at(7000));
        service.check(at(7000));
        expect(service.currentState).to.equal(PowerState.Off);
    });

    it('switches off from unknown state when the meter never replied', () => {
        service.check(at(0));
        service.check(at(Constants.PowerOutageTimeout));
        expect(service.currentState).to.equal(PowerState.Off);
        expect(changes[0].previous).to.equal(PowerState.Unknown);
        expect(changes[0].at.getTime()).to.equal(t0);
        // Unknown -> off at startup is not reported as a new outage
        expect(telegram.sendTelegramMessage.called).to.be.false;
    });

    it('restores power and leaves the message to the database layer', () => {
        powerOn();
        service.check(at(2000 + Constants.PowerOutageTimeout));
        const restoreAt = 2000 + 65 * 60000;
        powerOn(restoreAt);
        expect(service.currentState).to.equal(PowerState.On);
        const change = changes[changes.length - 1];
        expect(change.previous).to.equal(PowerState.Off);
        expect(change.at.getTime()).to.equal(t0 + restoreAt);
        expect(telegram.sendTelegramMessage.calledOnceWithMatch('outage detected')).to.be.true;
    });

    it('notifyPowerRestored reports the duration when it is known', () => {
        service.notifyPowerRestored(65 * 60000);
        service.notifyPowerRestored(null);
        expect(telegram.sendTelegramMessage.firstCall.args[0]).to.equal(
            'PowerMonitor: Power restored. Outage duration: 1h 5m',
        );
        expect(telegram.sendTelegramMessage.secondCall.args[0]).to.equal(
            'PowerMonitor: Power restored',
        );
    });

    it('does not send telegram messages in dev environment', () => {
        config.isDevEnvironment = true;
        powerOn();
        service.check(at(2000 + Constants.PowerOutageTimeout));
        expect(telegram.sendTelegramMessage.called).to.be.false;
    });

    it('formatDuration formats minutes and hours', () => {
        expect(formatDuration(0)).to.equal('0m');
        expect(formatDuration(45 * 60000)).to.equal('45m');
        expect(formatDuration(125 * 60000)).to.equal('2h 5m');
    });
});
