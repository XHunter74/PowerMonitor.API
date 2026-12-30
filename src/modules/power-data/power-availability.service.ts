import 'reflect-metadata';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { PowerAvailability } from '../../entities/power-availability.entity';
import { Repository } from 'typeorm';
import { WINSTON_LOGGER } from '../logger/logger.module';
import { Logger } from 'winston';
import * as fs from 'fs';
import { ConfigService } from '../../config/config.service';
import { PowerState, PowerStateChange } from '../collect-data/power-state.service';

/** Created while the power is off; holds the ISO time the outage started. */
export const POWER_OFF_FILE = 'power.off';

/** An outage that has ended; its duration is null when the last record is missing. */
export interface FinishedOutage {
    durationMs: number | null;
}

@Injectable()
export class PowerAvailabilityService {
    private isUpdateBlocked = true;
    /** The power is off: the last record is closed and must not be extended. */
    private isPowerOff = false;
    private lock: Promise<unknown> = Promise.resolve();

    constructor(
        @Inject(WINSTON_LOGGER) private readonly logger: Logger,
        @InjectRepository(PowerAvailability)
        private powerAvailabilityRepository: Repository<PowerAvailability>,
        private readonly configService: ConfigService,
    ) {}

    /** True while the power is off; survives a server restart. */
    get isOutageInProgress(): boolean {
        return this.isPowerOff;
    }

    async processApplicationStart() {
        this.logger.info(
            `[${PowerAvailabilityService.name}].${this.processApplicationStart.name} => Start`,
        );
        try {
            let powerAvailability: PowerAvailability;
            const powerOffSince = this.readPowerOffMarker();

            if (fs.existsSync('server.off')) {
                this.logger.info(
                    `[${PowerAvailabilityService.name}].${this.processApplicationStart.name} => Server stopped correctly.`,
                );
                fs.unlinkSync('server.off');
                const maxId = await this.powerAvailabilityRepository
                    .createQueryBuilder('pa')
                    .select('MAX(pa.id)', 'max')
                    .getRawOne();
                powerAvailability = await this.powerAvailabilityRepository.findOne({
                    where: { id: maxId['max'] },
                });
            } else {
                this.logger.error(
                    `[${PowerAvailabilityService.name}].${this.processApplicationStart.name} => Server stopped unexpectedly.`,
                );
            }

            if (powerOffSince) {
                // The server was restarted during a power outage: the last record was already
                // closed when the outage started. A new one is opened when the power is back.
                this.logger.info(
                    `[${PowerAvailabilityService.name}].${this.processApplicationStart.name} => ` +
                        `Power is off since ${powerOffSince.toISOString()}, waiting for it to return.`,
                );
                this.isPowerOff = true;
                return;
            }

            if (!powerAvailability) {
                powerAvailability = new PowerAvailability();
                powerAvailability.created = new Date(
                    new Date().getTime() - this.configService.rebootDuration,
                );
            }

            powerAvailability.updated = new Date();

            await this.powerAvailabilityRepository.save(powerAvailability);

            this.logger.info(
                `[${PowerAvailabilityService.name}].${this.processApplicationStart.name} => Finish`,
            );
        } finally {
            this.isUpdateBlocked = false;
        }
    }

    async updatePowerAvailability() {
        if (this.isUpdateBlocked) {
            return;
        }
        await this.runExclusive(() => this.extendLastRecord());
    }

    private async extendLastRecord() {
        if (this.isPowerOff) {
            return;
        }
        const maxId = await this.powerAvailabilityRepository
            .createQueryBuilder('pa')
            .select('MAX(pa.id)', 'max')
            .getRawOne();

        let powerAvailability = await this.powerAvailabilityRepository.findOne({
            where: { id: maxId.max },
        });

        if (!powerAvailability) {
            powerAvailability = new PowerAvailability();
        }

        powerAvailability.updated = new Date();

        await this.powerAvailabilityRepository.save(powerAvailability);
    }

    /**
     * Applies a power state change detected from the meter replies.
     * Must be subscribed only after processApplicationStart has finished.
     * Returns the outage if the change has ended one, otherwise null.
     */
    async processPowerStateChange(change: PowerStateChange): Promise<FinishedOutage | null> {
        return this.runExclusive(async () => {
            if (change.state === PowerState.On) {
                return this.processPowerOn(change.at);
            }
            if (change.state === PowerState.Off) {
                await this.processPowerOff(change.at);
            }
            return null;
        });
    }

    private async processPowerOff(at: Date) {
        if (this.isPowerOff) {
            return;
        }
        this.isPowerOff = true;
        this.writePowerOffMarker(at);

        const powerAvailability = await this.getLastRecord();
        if (powerAvailability) {
            powerAvailability.updated =
                at.getTime() > powerAvailability.created.getTime() ? at : powerAvailability.created;
            await this.powerAvailabilityRepository.save(powerAvailability);
        }
        this.logger.info(
            `[${PowerAvailabilityService.name}].${this.processPowerOff.name} => ` +
                `Power availability period closed at ${at.toISOString()}`,
        );
    }

    private async processPowerOn(at: Date): Promise<FinishedOutage | null> {
        if (!this.isPowerOff) {
            return null;
        }
        // The last record was closed when the outage started, even if the server was restarted since
        const lastRecord = await this.getLastRecord();
        const powerAvailability = new PowerAvailability();
        powerAvailability.created = at;
        powerAvailability.updated = new Date();
        await this.powerAvailabilityRepository.save(powerAvailability);

        this.isPowerOff = false;
        this.removePowerOffMarker();
        this.logger.info(
            `[${PowerAvailabilityService.name}].${this.processPowerOn.name} => ` +
                `New power availability period started at ${at.toISOString()}`,
        );
        return { durationMs: lastRecord ? at.getTime() - lastRecord.updated.getTime() : null };
    }

    private async getLastRecord(): Promise<PowerAvailability | null> {
        const maxId = await this.powerAvailabilityRepository
            .createQueryBuilder('pa')
            .select('MAX(pa.id)', 'max')
            .getRawOne();
        if (!maxId?.max) {
            return null;
        }
        return this.powerAvailabilityRepository.findOne({ where: { id: maxId.max } });
    }

    private runExclusive<T>(action: () => Promise<T>): Promise<T> {
        const result = this.lock.then(action);
        this.lock = result.catch(() => undefined);
        return result;
    }

    private readPowerOffMarker(): Date | null {
        try {
            if (!fs.existsSync(POWER_OFF_FILE)) {
                return null;
            }
            const date = new Date(fs.readFileSync(POWER_OFF_FILE, 'utf8').trim());
            return isNaN(date.getTime()) ? null : date;
        } catch {
            return null;
        }
    }

    private writePowerOffMarker(at: Date) {
        try {
            fs.writeFileSync(POWER_OFF_FILE, at.toISOString());
        } catch (error) {
            this.logger.debug(
                `[${PowerAvailabilityService.name}].${this.writePowerOffMarker.name} => Error: ${error}`,
            );
        }
    }

    private removePowerOffMarker() {
        try {
            if (fs.existsSync(POWER_OFF_FILE)) {
                fs.unlinkSync(POWER_OFF_FILE);
            }
        } catch (error) {
            this.logger.debug(
                `[${PowerAvailabilityService.name}].${this.removePowerOffMarker.name} => Error: ${error}`,
            );
        }
    }

    processApplicationShutdown(signal?: string) {
        this.logger.info(
            `[${PowerAvailabilityService.name}].${this.processApplicationShutdown.name} => Start`,
        );
        this.logger.info(
            `[${PowerAvailabilityService.name}].${this.processApplicationShutdown.name} => ` +
                `Received shutdown signal: '${signal}'`,
        );
        fs.writeFile('server.off', 'server.off', (error: any) => {
            if (error) {
                this.logger.debug(
                    `[${PowerAvailabilityService.name}].${this.processApplicationShutdown.name} => ` +
                        `Error creating of shutdown file: ${error}`,
                );
            }
        });

        this.logger.info(
            `[${PowerAvailabilityService.name}].${this.processApplicationShutdown.name} => Finish`,
        );
    }
}
