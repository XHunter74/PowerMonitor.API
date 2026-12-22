import { expect } from 'chai';
import * as sinon from 'sinon';
import { PowerAvailabilityService } from '../../src/modules/power-data/power-availability.service';
import { PowerAvailability } from '../../src/entities/power-availability.entity';
import { formatDuration, PowerState } from '../../src/modules/collect-data/power-state.service';

// Mocks
class LoggerMock {
    info = sinon.stub();
    error = sinon.stub();
    debug = sinon.stub();
}

class ConfigServiceMock {
    rebootDuration = 60000; // 60 seconds default
}

describe('PowerAvailabilityService', () => {
    let service: PowerAvailabilityService;
    let logger: LoggerMock;
    let repo: any;
    let configService: ConfigServiceMock;
    let fsStub: any;

    beforeEach(() => {
        logger = new LoggerMock();
        repo = {
            createQueryBuilder: sinon.stub(),
            findOne: sinon.stub(),
            save: sinon.stub(),
        };
        configService = new ConfigServiceMock();
        fsStub = {
            existsSync: sinon.stub(),
            unlinkSync: sinon.stub(),
            writeFile: sinon.stub(),
        };
        // Patch fs methods
        sinon.replace(require('fs'), 'existsSync', fsStub.existsSync);
        sinon.replace(require('fs'), 'unlinkSync', fsStub.unlinkSync);
        sinon.replace(require('fs'), 'writeFile', fsStub.writeFile);
        service = new PowerAvailabilityService(logger as any, repo as any, configService as any);
    });

    afterEach(() => {
        sinon.restore();
    });

    it('processApplicationStart handles server.off present', async () => {
        fsStub.existsSync.returns(true);
        const maxId = { max: 1 };
        const pa = new PowerAvailability();
        repo.createQueryBuilder.returns({
            select: sinon.stub().returnsThis(),
            getRawOne: sinon.stub().resolves(maxId),
        });
        repo.findOne.resolves(pa);
        repo.save.resolves(pa);
        await service.processApplicationStart();
        expect(fsStub.unlinkSync.calledOnceWith('server.off')).to.be.true;
        expect(repo.save.calledOnce).to.be.true;
        expect(logger.info.called).to.be.true;
    });

    it('processApplicationStart handles server.off absent', async () => {
        fsStub.existsSync.returns(false);
        repo.save.resolves({});
        await service.processApplicationStart();
        expect(logger.error.called).to.be.true;
        expect(repo.save.calledOnce).to.be.true;
    });

    it('updatePowerAvailability creates new if not found', async () => {
        (service as any).isUpdateBlocked = false;
        repo.createQueryBuilder.returns({
            select: sinon.stub().returnsThis(),
            getRawOne: sinon.stub().resolves({ max: 2 }),
        });
        repo.findOne.resolves(undefined);
        repo.save.resolves({});
        await service.updatePowerAvailability();
        expect(repo.save.calledOnce).to.be.true;
    });

    it('updatePowerAvailability updates if found', async () => {
        (service as any).isUpdateBlocked = false;
        repo.createQueryBuilder.returns({
            select: sinon.stub().returnsThis(),
            getRawOne: sinon.stub().resolves({ max: 2 }),
        });
        repo.findOne.resolves(new PowerAvailability());
        repo.save.resolves({});
        await service.updatePowerAvailability();
        expect(repo.save.calledOnce).to.be.true;
    });

    it('processApplicationShutdown writes server.off and logs', () => {
        fsStub.writeFile.yields(null);
        service.processApplicationShutdown('SIGTERM');
        expect(fsStub.writeFile.calledOnceWith('server.off', 'server.off')).to.be.true;
        expect(logger.info.called).to.be.true;
    });

    it('processApplicationShutdown logs error if write fails', () => {
        fsStub.writeFile.yields(new Error('fail'));
        service.processApplicationShutdown('SIGINT');
        expect(logger.debug.called).to.be.true;
    });
    describe('power state changes', () => {
        let readFileSync: sinon.SinonStub;
        let writeFileSync: sinon.SinonStub;
        let lastRecord: PowerAvailability;

        const qb = (max: number | null) => ({
            select: sinon.stub().returnsThis(),
            getRawOne: sinon.stub().resolves({ max }),
        });

        beforeEach(() => {
            readFileSync = sinon.stub();
            writeFileSync = sinon.stub();
            sinon.replace(require('fs'), 'readFileSync', readFileSync);
            sinon.replace(require('fs'), 'writeFileSync', writeFileSync);
            lastRecord = new PowerAvailability();
            lastRecord.id = 5;
            lastRecord.created = new Date('2026-12-21T08:00:00Z');
            lastRecord.updated = new Date('2026-12-21T10:00:04Z');
            repo.createQueryBuilder.returns(qb(5));
            repo.findOne.resolves(lastRecord);
            repo.save.resolves({});
            (service as any).isUpdateBlocked = false;
        });

        it('power off closes the last record at the outage time and writes the marker', async () => {
            const at = new Date('2026-12-21T10:00:00Z');
            await service.processPowerStateChange({
                previous: PowerState.On,
                state: PowerState.Off,
                at,
            });
            expect(repo.save.calledOnce).to.be.true;
            expect(repo.save.firstCall.args[0].updated.getTime()).to.equal(at.getTime());
            expect(writeFileSync.calledOnceWith('power.off', at.toISOString())).to.be.true;
        });

        it('heartbeat does not extend the record while the power is off', async () => {
            await service.processPowerStateChange({
                previous: PowerState.On,
                state: PowerState.Off,
                at: new Date('2026-12-21T10:00:00Z'),
            });
            repo.save.resetHistory();
            await service.updatePowerAvailability();
            expect(repo.save.called).to.be.false;
        });

        it('power on after an outage starts a new record and removes the marker', async () => {
            await service.processPowerStateChange({
                previous: PowerState.On,
                state: PowerState.Off,
                at: new Date('2026-12-21T10:00:00Z'),
            });
            repo.save.resetHistory();
            fsStub.existsSync.returns(true);
            const at = new Date('2026-12-21T12:00:00Z');
            const outage = await service.processPowerStateChange({
                previous: PowerState.Off,
                state: PowerState.On,
                at,
            });
            expect(outage).to.deep.equal({ durationMs: 2 * 3600000 });
            expect(repo.save.calledOnce).to.be.true;
            const saved = repo.save.firstCall.args[0];
            expect(saved.id).to.be.undefined;
            expect(saved.created.getTime()).to.equal(at.getTime());
            expect(fsStub.unlinkSync.calledOnceWith('power.off')).to.be.true;

            repo.save.resetHistory();
            await service.updatePowerAvailability();
            expect(repo.save.calledOnce).to.be.true;
        });

        it('power on without a preceding outage changes nothing', async () => {
            const outage = await service.processPowerStateChange({
                previous: PowerState.Unknown,
                state: PowerState.On,
                at: new Date(),
            });
            expect(outage).to.be.null;
            expect(repo.save.called).to.be.false;
        });

        it('a second power off is ignored', async () => {
            const change = {
                previous: PowerState.On,
                state: PowerState.Off,
                at: new Date('2026-12-21T10:00:00Z'),
            };
            await service.processPowerStateChange(change);
            await service.processPowerStateChange(change);
            expect(repo.save.calledOnce).to.be.true;
        });

        it('restart during an outage keeps the closed record and waits for the power', async () => {
            fsStub.existsSync.callsFake((f: string) => f === 'server.off' || f === 'power.off');
            readFileSync.returns('2026-12-21T10:00:00.000Z');
            await service.processApplicationStart();
            expect(fsStub.unlinkSync.calledOnceWith('server.off')).to.be.true;
            expect(repo.save.called).to.be.false;

            await service.updatePowerAvailability();
            expect(repo.save.called).to.be.false;

            const at = new Date('2026-12-21T12:00:00Z');
            await service.processPowerStateChange({
                previous: PowerState.Unknown,
                state: PowerState.On,
                at,
            });
            expect(repo.save.calledOnce).to.be.true;
            expect(repo.save.firstCall.args[0].created.getTime()).to.equal(at.getTime());
        });

        it('outage duration is taken from the database after a restart', async () => {
            // The outage of 2026-12-22: the server was restarted at 13:12, the message said 1h 18m
            fsStub.existsSync.callsFake((f: string) => f === 'server.off' || f === 'power.off');
            readFileSync.returns('2026-12-22T11:00:25.748Z');
            lastRecord.updated = new Date('2026-12-22T11:00:25.748Z');
            await service.processApplicationStart();
            await service.processPowerStateChange({
                previous: PowerState.Unknown,
                state: PowerState.Off,
                at: new Date('2026-12-22T11:12:22.074Z'),
            });
            const at = new Date('2026-12-22T12:30:35.441Z');
            const outage = await service.processPowerStateChange({
                previous: PowerState.Off,
                state: PowerState.On,
                at,
            });
            expect(outage.durationMs).to.equal(at.getTime() - lastRecord.updated.getTime());
            expect(formatDuration(outage.durationMs)).to.equal('1h 30m');
        });

        it('outage duration is unknown when there are no records', async () => {
            (service as any).isPowerOff = true;
            repo.createQueryBuilder.returns(qb(null));
            const outage = await service.processPowerStateChange({
                previous: PowerState.Off,
                state: PowerState.On,
                at: new Date(),
            });
            expect(outage).to.deep.equal({ durationMs: null });
        });

        it('unexpected restart during an outage does not create a record', async () => {
            fsStub.existsSync.callsFake((f: string) => f === 'power.off');
            readFileSync.returns('2026-12-21T10:00:00.000Z');
            await service.processApplicationStart();
            expect(repo.save.called).to.be.false;
        });

        it('an unreadable marker falls back to the old startup logic', async () => {
            fsStub.existsSync.returns(false);
            await service.processApplicationStart();
            expect(repo.save.calledOnce).to.be.true;
        });

        it('heartbeat and power off do not overlap', async () => {
            let release: () => void;
            repo.findOne.onFirstCall().returns(
                new Promise((resolve) => {
                    release = () => resolve(lastRecord);
                }),
            );
            const heartbeat = service.updatePowerAvailability();
            const at = new Date('2026-12-21T10:00:00Z');
            const off = service.processPowerStateChange({
                previous: PowerState.On,
                state: PowerState.Off,
                at,
            });
            release();
            await Promise.all([heartbeat, off]);
            expect(repo.save.calledTwice).to.be.true;
            expect(repo.save.secondCall.args[0].updated.getTime()).to.equal(at.getTime());
        });
    });
});
