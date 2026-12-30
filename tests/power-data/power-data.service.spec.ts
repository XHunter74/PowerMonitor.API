import { expect } from 'chai';
import * as sinon from 'sinon';
import { PowerDataService } from '../../src/modules/power-data/power-data.service';
import { PowerDataStatsModel } from '../../src/shared/models/power-data-stats.model';

interface AvailabilityRow {
    id: number;
    created: Date;
    updated: Date;
}

// Query builder fake that applies the same range filters as the real queries in
// PowerDataService.getPowerAvailabilityData.
function fakeAvailabilityRepo(rows: AvailabilityRow[]) {
    return {
        createQueryBuilder: () => {
            const qb: any = { whereClause: '', params: {} };
            qb.where = (clause: string) => {
                qb.whereClause = clause;
                return qb;
            };
            qb.orderBy = () => qb;
            qb.setParameters = (params: any) => {
                qb.params = params;
                return qb;
            };
            const inRange = (field: 'created' | 'updated') =>
                rows
                    .filter(
                        (r) => r[field] >= qb.params.startDate && r[field] <= qb.params.finishDate,
                    )
                    .sort((a, b) => a[field].getTime() - b[field].getTime());
            qb.getMany = async () =>
                inRange(qb.whereClause.startsWith('record.updated') ? 'updated' : 'created');
            qb.getOne = async () => {
                if (qb.whereClause.startsWith('record.id <')) {
                    return (
                        rows.filter((r) => r.id < qb.params.id).sort((a, b) => b.id - a.id)[0] ??
                        null
                    );
                }
                if (qb.whereClause.startsWith('record.created <')) {
                    return (
                        rows
                            .filter((r) => r.created < qb.params.startDate)
                            .sort((a, b) => b.created.getTime() - a.created.getTime())[0] ?? null
                    );
                }
                return (
                    rows
                        .filter((r) => r.created > qb.params.finishDate)
                        .sort((a, b) => a.created.getTime() - b.created.getTime())[0] ?? null
                );
            };
            return qb;
        },
    };
}

// Rows of the power_availability table from the production incident (Sep 2026).
const incidentRows: AvailabilityRow[] = [
    {
        id: 2874,
        created: new Date(2026, 7, 1, 10, 0, 0, 0),
        updated: new Date(2026, 8, 20, 9, 30, 0, 0),
    },
    {
        id: 2875,
        created: new Date(2026, 8, 20, 9, 44, 42, 326),
        updated: new Date(2026, 8, 23, 22, 8, 22, 109),
    },
    {
        id: 2876,
        created: new Date(2026, 8, 25, 12, 13, 35, 842),
        updated: new Date(2026, 8, 25, 12, 25, 34, 906),
    },
];

const startOfDay = (day: number) => new Date(2026, 8, day, 0, 0, 0, 0);
const endOfDay = (day: number) => new Date(2026, 8, day, 23, 59, 59, 999);

describe('PowerDataService', () => {
    let service: PowerDataService;
    let voltageAmperageRepo: any;
    let voltageRepo: any;
    let powerDataRepo: any;
    let powerAvailabilityRepo: any;
    let cacheManager: any;
    let powerAvailabilityService: any;

    beforeEach(() => {
        voltageAmperageRepo = {
            createQueryBuilder: sinon.stub(),
            findOne: sinon.stub(),
            save: sinon.stub(),
            getMany: sinon.stub(),
        };
        voltageRepo = { createQueryBuilder: sinon.stub(), getMany: sinon.stub() };
        powerDataRepo = { createQueryBuilder: sinon.stub(), getMany: sinon.stub() };
        powerAvailabilityRepo = { createQueryBuilder: sinon.stub(), getMany: sinon.stub() };
        cacheManager = { get: sinon.stub(), set: sinon.stub() };
        powerAvailabilityService = { isOutageInProgress: false };
        service = new PowerDataService(
            voltageAmperageRepo,
            voltageRepo,
            powerDataRepo,
            powerAvailabilityRepo,
            cacheManager,
            powerAvailabilityService,
        );
    });

    afterEach(() => {
        sinon.restore();
    });

    it('getPowerAvailabilityData returns pairs sorted and filtered', async () => {
        const repoStub = {
            createQueryBuilder: sinon.stub(),
        } as any;
        // first query: start events - event that started on May 21
        const qbStart = {
            where: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            setParameters: sinon.stub().returnsThis(),
            getMany: sinon.stub().resolves([
                {
                    id: 1,
                    created: new Date('2025-05-21T23:00:00Z'),
                    updated: new Date('2025-05-22T01:00:00Z'),
                },
            ]),
        };
        // second query: finish events - same event finishes on May 22
        const qbFinish = {
            where: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            setParameters: sinon.stub().returnsThis(),
            getMany: sinon.stub().resolves([
                {
                    id: 1,
                    created: new Date('2025-05-21T23:00:00Z'),
                    updated: new Date('2025-05-22T01:00:00Z'),
                },
            ]),
        };
        // chain calls
        powerAvailabilityRepo.createQueryBuilder.onFirstCall().returns(qbStart);
        powerAvailabilityRepo.createQueryBuilder.onSecondCall().returns(qbFinish);
        // third query: the first event is a start, so the previous record is looked up (none)
        const qbPrevious = {
            where: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            setParameters: sinon.stub().returnsThis(),
            getOne: sinon.stub().resolves(null),
        };
        powerAvailabilityRepo.createQueryBuilder.onThirdCall().returns(qbPrevious);
        // fourth query: the last event is a finish, so the next record after the range is looked up
        const qbNext = {
            where: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            setParameters: sinon.stub().returnsThis(),
            getOne: sinon.stub().resolves(null),
        };
        powerAvailabilityRepo.createQueryBuilder.onCall(3).returns(qbNext);
        // reuse existing cacheManager stub
        service = new PowerDataService(
            voltageAmperageRepo,
            voltageRepo,
            powerDataRepo,
            powerAvailabilityRepo,
            cacheManager,
            powerAvailabilityService,
        );
        const result = await service.getPowerAvailabilityData(
            new Date('2025-05-22'),
            new Date('2025-05-22'),
        );
        // with only a single start and finish event spanning midnight (started May 21, ended May 22),
        // when querying only for May 22, result should be empty because the event doesn't fully fall within the date range
        expect(result).to.be.an('array').that.is.empty;
    });

    describe('outage spanning several days (23.09 22:08 - 25.09 12:13)', () => {
        const getData = (startDay: number, finishDay: number) => {
            const repo = fakeAvailabilityRepo(incidentRows);
            const svc = new PowerDataService(
                voltageAmperageRepo,
                voltageRepo,
                powerDataRepo,
                repo as any,
                cacheManager,
                powerAvailabilityService,
            );
            return svc.getPowerAvailabilityData(startOfDay(startDay), endOfDay(finishDay));
        };

        it('returns an item for every day of the outage, including the full middle day', async () => {
            const result = await getData(23, 25);
            expect(result.map((r) => r.day)).to.deep.equal([23, 24, 25]);
            expect(result[0].duration).to.equal(
                endOfDay(23).getTime() - incidentRows[1].updated.getTime(),
            );
            expect(result[1].duration).to.equal(endOfDay(24).getTime() - startOfDay(24).getTime());
            expect(result[2].duration).to.equal(
                incidentRows[2].created.getTime() - startOfDay(25).getTime(),
            );
        });

        it('returns the full day when only the middle day is requested', async () => {
            const result = await getData(24, 24);
            expect(result).to.have.length(1);
            expect(result[0].day).to.equal(24);
            expect(result[0].duration).to.equal(endOfDay(24).getTime() - startOfDay(24).getTime());
        });

        it('returns the last two days when the window starts on the middle day', async () => {
            const result = await getData(24, 25);
            expect(result.map((r) => r.day)).to.deep.equal([24, 25]);
        });

        it('returns only the restore day when the window starts on it', async () => {
            const result = await getData(25, 25);
            expect(result.map((r) => r.day)).to.deep.equal([25]);
        });

        it('keeps the outage tail when the closing record is beyond the loaded range', async () => {
            const result = await getData(21, 23);
            expect(result.map((r) => r.day)).to.deep.equal([23]);
            expect(result[0].duration).to.equal(
                endOfDay(23).getTime() - incidentRows[1].updated.getTime(),
            );
        });

        it('returns every outage day of the month for a whole-month window', async () => {
            const result = await getData(1, 30);
            expect(result.map((r) => r.day)).to.deep.equal([20, 23, 24, 25]);
        });

        it('daily aggregation contains days 23, 24 and 25 for the whole month', async () => {
            const repo = fakeAvailabilityRepo(incidentRows);
            const svc = new PowerDataService(
                voltageAmperageRepo,
                voltageRepo,
                powerDataRepo,
                repo as any,
                cacheManager,
                powerAvailabilityService,
            );
            const daily = await svc.getPowerAvailabilityDailyData(startOfDay(1), endOfDay(30));
            expect(daily.map((r) => r.day)).to.deep.equal([20, 23, 24, 25]);
        });
    });

    describe('outage that is still going on (since 30.12 21:04)', () => {
        const rows: AvailabilityRow[] = [
            {
                id: 3180,
                created: new Date(2026, 11, 30, 13, 16, 12, 835),
                updated: new Date(2026, 11, 30, 15, 1, 1, 364),
            },
            {
                id: 3182,
                created: new Date(2026, 11, 30, 19, 57, 14, 12),
                updated: new Date(2026, 11, 30, 21, 4, 47, 129),
            },
        ];
        const outageStart = rows[1].updated;
        const dec = (day: number) => new Date(2026, 11, day);
        const decEnd = (day: number) => new Date(2026, 11, day, 23, 59, 59, 999);
        let clock: sinon.SinonFakeTimers;

        const createService = (data = rows) =>
            new PowerDataService(
                voltageAmperageRepo,
                voltageRepo,
                powerDataRepo,
                fakeAvailabilityRepo(data) as any,
                cacheManager,
                powerAvailabilityService,
            );
        const setNow = (now: Date) => {
            clock = sinon.useFakeTimers({ now, toFake: ['Date'] });
        };

        beforeEach(() => {
            powerAvailabilityService.isOutageInProgress = true;
        });

        afterEach(() => {
            clock.restore();
        });

        it('is shown up to the end of the previous day', async () => {
            setNow(new Date(2026, 11, 31, 0, 32));
            const result = await createService().getPowerAvailabilityData(dec(30), decEnd(30));
            expect(result).to.have.length(2);
            expect(result[1].start).to.deep.equal(outageStart);
            expect(result[1].finish).to.deep.equal(decEnd(30));
            expect(result[1].day).to.equal(30);
            expect(result[1].duration).to.equal(decEnd(30).getTime() - outageStart.getTime());
        });

        it('does not show the current day, neither alone nor in the month', async () => {
            setNow(new Date(2026, 11, 31, 0, 32));
            const today = await createService().getPowerAvailabilityData(dec(31), decEnd(31));
            expect(today).to.be.empty;
            const month = await createService().getPowerAvailabilityDailyData(dec(1), decEnd(31));
            expect(month.map((e) => e.day)).to.deep.equal([30]);
            expect(month[0].events).to.equal(2);
        });

        it('is not shown on the day it started', async () => {
            setNow(new Date(2026, 11, 30, 22, 0));
            const result = await createService().getPowerAvailabilityData(dec(30), decEnd(30));
            expect(result).to.have.length(1);
        });

        it('is not shown when the power is on', async () => {
            powerAvailabilityService.isOutageInProgress = false;
            setNow(new Date(2026, 11, 31, 0, 32));
            const result = await createService().getPowerAvailabilityData(dec(30), decEnd(30));
            expect(result).to.have.length(1);
        });

        it('shows full days and the next month when it lasts for many days', async () => {
            setNow(new Date(2027, 0, 5, 10, 0));
            const start = new Date(2027, 0, 1);
            const month = await createService().getPowerAvailabilityDailyData(
                start,
                new Date(2027, 0, 31, 23, 59, 59, 999),
            );
            expect(month.map((e) => e.day)).to.deep.equal([1, 2, 3, 4]);
            const day = await createService().getPowerAvailabilityData(
                new Date(2027, 0, 3),
                new Date(2027, 0, 3, 23, 59, 59, 999),
            );
            expect(day).to.have.length(1);
            expect(day[0].duration).to.equal(24 * 3600000 - 1);
        });

        it('shows the same full day after the power has returned', async () => {
            powerAvailabilityService.isOutageInProgress = false;
            setNow(new Date(2027, 0, 8, 10, 0));
            const restored = new Date(2027, 0, 7, 9, 0);
            const data = [...rows, { id: 3183, created: restored, updated: new Date() }];
            const day = await createService(data).getPowerAvailabilityData(
                new Date(2027, 0, 3),
                new Date(2027, 0, 3, 23, 59, 59, 999),
            );
            expect(day).to.have.length(1);
            expect(day[0].duration).to.equal(24 * 3600000 - 1);
        });

        it('shows nothing when the power was on during the whole range', async () => {
            powerAvailabilityService.isOutageInProgress = false;
            setNow(new Date(2027, 0, 8, 10, 0));
            const data = [{ id: 1, created: dec(1), updated: new Date() }];
            const day = await createService(data).getPowerAvailabilityData(dec(20), decEnd(20));
            expect(day).to.be.empty;
        });
    });

    describe('period before the first record (monitoring started 06.06.2019)', () => {
        // Rows: monitoring started on 06.06 10:00, outages 06.06 18:30-19:15 and 10.06 08:00-08:20.
        const firstRows: AvailabilityRow[] = [
            {
                id: 1,
                created: new Date(2019, 5, 6, 10, 0, 0, 0),
                updated: new Date(2019, 5, 6, 18, 30, 0, 0),
            },
            {
                id: 2,
                created: new Date(2019, 5, 6, 19, 15, 0, 0),
                updated: new Date(2019, 5, 10, 8, 0, 0, 0),
            },
            {
                id: 3,
                created: new Date(2019, 5, 10, 8, 20, 0, 0),
                updated: new Date(2019, 5, 12, 12, 0, 0, 0),
            },
        ];
        const createService = () =>
            new PowerDataService(
                voltageAmperageRepo,
                voltageRepo,
                powerDataRepo,
                fakeAvailabilityRepo(firstRows) as any,
                cacheManager,
                powerAvailabilityService,
            );
        const yearStart = new Date(2019, 0, 1, 0, 0, 0, 0);
        const yearFinish = new Date(2019, 11, 31, 23, 59, 59, 999);

        it('does not count the time before the first record as an outage', async () => {
            const result = await createService().getPowerAvailabilityData(yearStart, yearFinish);
            expect(result.map((r) => [r.month, r.day])).to.deep.equal([
                [6, 6],
                [6, 10],
            ]);
            expect(result[0].duration).to.equal(45 * 60 * 1000);
            expect(result[1].duration).to.equal(20 * 60 * 1000);
        });

        it('returns nothing for a window that ends before the first record', async () => {
            const result = await createService().getPowerAvailabilityData(
                yearStart,
                new Date(2019, 4, 31, 23, 59, 59, 999),
            );
            expect(result).to.be.an('array').that.is.empty;
        });

        it('returns nothing for a window that ends the day before the first record', async () => {
            const result = await createService().getPowerAvailabilityData(
                yearStart,
                new Date(2019, 5, 5, 23, 59, 59, 999),
            );
            expect(result).to.be.an('array').that.is.empty;
        });

        it('monthly aggregation has only June for the first year', async () => {
            const monthly = await createService().getPowerAvailabilityMonthlyData(
                yearStart,
                yearFinish,
            );
            expect(monthly).to.deep.equal([
                { year: 2019, month: 6, duration: 65 * 60 * 1000, events: 2 },
            ]);
        });
    });

    it('getPowerAvailabilityDailyData does not merge 31 Jan and 1 Feb', async () => {
        const stubData = [
            { year: 2026, month: 1, day: 31, duration: 10 },
            { year: 2026, month: 2, day: 1, duration: 20 },
        ];
        sinon.stub(service, 'getPowerAvailabilityData' as any).resolves(stubData as any);
        const daily = await service.getPowerAvailabilityDailyData(
            new Date(2026, 0, 31),
            new Date(2026, 1, 1),
        );
        expect(daily).to.deep.equal([
            { year: 2026, month: 1, day: 31, duration: 10, events: 1 },
            { year: 2026, month: 2, day: 1, duration: 20, events: 1 },
        ]);
    });

    it('getPowerAvailabilityDailyData aggregates events per day', async () => {
        // stub getPowerAvailabilityData
        const stubData = [
            { year: 2025, month: 5, day: 22, duration: 10, events: 1 },
            { year: 2025, month: 5, day: 22, duration: 15, events: 1 },
            { year: 2025, month: 5, day: 23, duration: 20, events: 1 },
        ];
        sinon.stub(service, 'getPowerAvailabilityData' as any).resolves(stubData as any);
        const daily = await service.getPowerAvailabilityDailyData(
            new Date('2025-05-22'),
            new Date('2025-05-23'),
        );
        expect(daily).to.deep.include.members([
            { year: 2025, month: 5, day: 22, duration: 25, events: 2 },
            { year: 2025, month: 5, day: 23, duration: 20, events: 1 },
        ]);
    });

    it('getPowerAvailabilityMonthlyData aggregates events per month', async () => {
        const stubData = [
            { year: 2025, month: 5, day: 1, duration: 5, events: 1 },
            { year: 2025, month: 5, day: 2, duration: 10, events: 1 },
            { year: 2025, month: 6, day: 1, duration: 20, events: 1 },
        ];
        sinon.stub(service, 'getPowerAvailabilityData' as any).resolves(stubData as any);
        const monthly = await service.getPowerAvailabilityMonthlyData(
            new Date('2025-05-01'),
            new Date('2025-06-30'),
        );
        expect(monthly).to.deep.include.members([
            { year: 2025, month: 5, duration: 15, events: 2 },
            { year: 2025, month: 6, duration: 20, events: 1 },
        ]);
    });

    it('getPowerAvailabilityYearlyData aggregates events per year', async () => {
        const stubData = [
            { year: 2024, month: 12, day: 31, duration: 30, events: 1 },
            { year: 2025, month: 1, day: 1, duration: 40, events: 1 },
            { year: 2025, month: 5, day: 22, duration: 50, events: 1 },
        ];
        sinon.stub(service, 'getPowerAvailabilityData' as any).resolves(stubData as any);
        const yearly = await service.getPowerAvailabilityYearlyData(
            new Date('2024-12-01'),
            new Date('2025-12-31'),
        );
        expect(yearly).to.deep.include.members([
            { year: 2024, duration: 30, events: 1 },
            { year: 2025, duration: 90, events: 2 },
        ]);
    });

    it('getVoltageAmperage returns mapped stats', async () => {
        const qb = {
            where: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            setParameters: sinon.stub().returnsThis(),
            getMany: sinon.stub().resolves([
                {
                    created: new Date('2025-05-22T10:00:00Z'),
                    hours: 10,
                    amperageMin: 1,
                    amperageMax: 3,
                    amperageSum: 10,
                    voltageMin: 100,
                    voltageMax: 110,
                    voltageSum: 440,
                    samples: 2,
                },
            ]),
        };
        voltageAmperageRepo.createQueryBuilder.returns(qb as any);
        const arr = await service.getVoltageAmperage(
            new Date('2025-05-22'),
            new Date('2025-05-22'),
        );
        expect(arr).to.have.length(1);
        expect(arr[0]).to.include({
            hours: 10,
            amperageMin: 1,
            amperageMax: 3,
            amperageAvg: 5,
            voltageMin: 100,
            voltageMax: 110,
            voltageAvg: 220,
        });
    });

    it('getVoltageData returns mapped records', async () => {
        const qb = {
            where: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            setParameters: sinon.stub().returnsThis(),
            getMany: sinon.stub().resolves([{ created: new Date('2025-05-22'), voltage: 230 }]),
        };
        voltageRepo.createQueryBuilder.returns(qb as any);
        const volt = await service.getVoltageData(new Date('2025-05-22'), new Date('2025-05-22'));
        expect(volt).to.deep.equal([{ created: new Date('2025-05-22'), voltage: 230 }]);
    });

    describe('caching behaviour', () => {
        let clock: sinon.SinonFakeTimers;
        before(() => {
            // freeze time to 2025-05-25 to make historical checks deterministic
            clock = sinon.useFakeTimers(new Date('2025-05-25T00:00:00Z').getTime());
        });
        after(() => {
            clock.restore();
        });
        it('getPowerDataHourly returns cached data when available', async () => {
            const start = new Date('2025-05-20');
            const finish = new Date('2025-05-23');
            const key = `powerDataHourly:${start.toISOString()}:${finish.toISOString()}`;
            const dummy = [{ created: start, hours: 1, power: 1 }];
            cacheManager.get.withArgs(key).resolves(dummy);
            const result = await service.getPowerDataHourly(start, finish);
            expect(result).to.deep.equal(dummy);
            sinon.assert.notCalled(powerDataRepo.createQueryBuilder);
        });

        it('getPowerDataDaily returns cached data when available', async () => {
            const start = new Date('2025-05-20');
            const finish = new Date('2025-05-23');
            const key = `powerDataDaily:${start.toISOString()}:${finish.toISOString()}`;
            const dummy = [{ created: start, power: 2 }];
            cacheManager.get.withArgs(key).resolves(dummy);
            const result = await service.getPowerDataDaily(start, finish);
            expect(result).to.deep.equal(dummy);
            sinon.assert.notCalled(powerDataRepo.createQueryBuilder);
        });

        it('getPowerDataMonthly returns cached data when available', async () => {
            // use a historical range (finish before current date May 25, 2025)
            const start = new Date('2025-05-01');
            const finish = new Date('2025-05-24');
            const key = `powerDataMonthly:${start.toISOString()}:${finish.toISOString()}`;
            const dummy = [{ year: 2025, month: 5, power: 5 }];
            cacheManager.get.withArgs(key).resolves(dummy);
            const result = await service.getPowerDataMonthly(start, finish);
            expect(result).to.deep.equal(dummy);
            sinon.assert.notCalled(powerDataRepo.createQueryBuilder);
        });

        it('getPowerAvailabilityData returns cached data when available', async () => {
            const start = new Date('2025-05-20');
            const finish = new Date('2025-05-23');
            const key = `powerAvailabilityData:v4:${start.toISOString()}:${finish.toISOString()}`;
            const dummy = [{ start, finish, duration: 3600 }];
            cacheManager.get.withArgs(key).resolves(dummy);
            const result = await service.getPowerAvailabilityData(start, finish);
            expect(result).to.deep.equal(dummy);
            sinon.assert.notCalled(powerAvailabilityRepo.createQueryBuilder);
        });

        it('getPowerAvailabilityDailyData returns cached data when available', async () => {
            const start = new Date('2025-05-20');
            const finish = new Date('2025-05-23');
            const key = `powerAvailabilityDaily:v4:${start.toISOString()}:${finish.toISOString()}`;
            const dummy = [{ year: 2025, month: 5, day: 20, duration: 3600, events: 1 }];
            cacheManager.get.withArgs(key).resolves(dummy);
            const spy = sinon.spy(service, 'getPowerAvailabilityData');
            const result = await service.getPowerAvailabilityDailyData(start, finish);
            expect(result).to.deep.equal(dummy);
            sinon.assert.notCalled(spy);
            spy.restore();
        });

        it('getPowerAvailabilityMonthlyData returns cached data when available', async () => {
            const start = new Date('2025-05-01');
            const finish = new Date('2025-05-24');
            const key = `powerAvailabilityMonthly:v4:${start.toISOString()}:${finish.toISOString()}`;
            const dummy = [{ year: 2025, month: 5, duration: 7200, events: 2 }];
            cacheManager.get.withArgs(key).resolves(dummy);
            const spy = sinon.spy(service, 'getPowerAvailabilityData');
            const result = await service.getPowerAvailabilityMonthlyData(start, finish);
            expect(result).to.deep.equal(dummy);
            sinon.assert.notCalled(spy);
            spy.restore();
        });

        it('getVoltageAmperage returns cached data when available', async () => {
            const start = new Date('2025-05-20');
            const finish = new Date('2025-05-23');
            const key = `voltageAmperage:${start.toISOString()}:${finish.toISOString()}`;
            const dummy = [{ created: start, hours: 1, voltageAvg: 230, amperageAvg: 10 }];
            cacheManager.get.withArgs(key).resolves(dummy);
            const result = await service.getVoltageAmperage(start, finish);
            expect(result).to.deep.equal(dummy);
            sinon.assert.notCalled(voltageAmperageRepo.createQueryBuilder);
        });
    });

    it('getPowerDataStats returns mapped stats', async () => {
        const qb = {
            select: sinon.stub().returnsThis(),
            where: sinon.stub().returnsThis(),
            andWhere: sinon.stub().returnsThis(),
            groupBy: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            getRawMany: sinon
                .stub()
                .resolves([{ month: 5, day_of_week: 3, hours: 12, power: '2.5' }]),
        };
        powerDataRepo.createQueryBuilder.returns(qb);
        const result = await service.getPowerDataStats(5, 3);
        expect(result).to.have.length(1);
        expect(result[0]).to.be.instanceOf(PowerDataStatsModel);
        expect(result[0]).to.include({ month: 5, day_of_week: 3, hours: 12, power: 2.5 });
    });

    it('getPowerDataHourly returns mapped records', async () => {
        const qb = {
            where: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            addOrderBy: sinon.stub().returnsThis(),
            getMany: sinon
                .stub()
                .resolves([{ created: new Date('2025-05-22'), hours: 10, power: 2000 }]),
        };
        powerDataRepo.createQueryBuilder.returns(qb);
        const result = await service.getPowerDataHourly(
            new Date('2025-05-22'),
            new Date('2025-05-23'),
        );
        expect(result).to.have.length(1);
        expect(result[0]).to.include({ hours: 10, power: 2 });
    });

    it('getPowerDataDaily returns mapped records', async () => {
        const qb = {
            select: sinon.stub().returnsThis(),
            groupBy: sinon.stub().returnsThis(),
            where: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            getRawMany: sinon.stub().resolves([{ created: new Date('2025-05-22'), power: 3000 }]),
        };
        powerDataRepo.createQueryBuilder.returns(qb);
        const result = await service.getPowerDataDaily(
            new Date('2025-05-22'),
            new Date('2025-05-23'),
        );
        expect(result).to.have.length(1);
        expect(result[0].power).to.equal(3);
    });

    it('getPowerDataMonthly returns mapped records', async () => {
        const qb = {
            select: sinon.stub().returnsThis(),
            addSelect: sinon.stub().returnsThis(),
            groupBy: sinon.stub().returnsThis(),
            where: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            setParameters: sinon.stub().returnsThis(),
            getRawMany: sinon.stub().resolves([{ year: 2025, month: 5, power: 6000 }]),
        };
        powerDataRepo.createQueryBuilder.returns(qb);
        const result = await service.getPowerDataMonthly(
            new Date('2025-05-01'),
            new Date('2025-05-31'),
        );
        expect(result).to.have.length(1);
        expect(result[0]).to.include({ year: 2025, month: 5, power: 6 });
    });

    it('getPowerDataYearly returns mapped records', async () => {
        const qb = {
            select: sinon.stub().returnsThis(),
            addSelect: sinon.stub().returnsThis(),
            groupBy: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            getRawMany: sinon.stub().resolves([{ year: 2025, power: 12000 }]),
        };
        powerDataRepo.createQueryBuilder.returns(qb);
        const result = await service.getPowerDataYearly();
        expect(result).to.have.length(1);
        expect(result[0].power).to.equal(12);
    });

    it('getPowerAvailabilityData returns empty if not enough records', async () => {
        powerAvailabilityRepo.createQueryBuilder.returns({
            where: sinon.stub().returnsThis(),
            orderBy: sinon.stub().returnsThis(),
            setParameters: sinon.stub().returnsThis(),
            getMany: sinon.stub().resolves([]),
            getOne: sinon.stub().resolves(null),
        });
        const result = await service.getPowerAvailabilityData(
            new Date('2025-05-01'),
            new Date('2025-05-02'),
        );
        expect(result).to.deep.equal([]);
    });
});
