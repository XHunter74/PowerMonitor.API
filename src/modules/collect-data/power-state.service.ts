import 'reflect-metadata';
import { Inject, Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { Logger } from 'winston';
import { WINSTON_LOGGER } from '../logger/logger.module';
import { ModbusService } from './modbus.service';
import { TelegramService } from '../messages/telegram.service';
import { ConfigService } from '../../config/config.service';
import { Constants } from '../../config/constants';

export enum PowerState {
    Unknown = 'unknown',
    On = 'on',
    Off = 'off',
}

export interface PowerStateChange {
    previous: PowerState;
    state: PowerState;
    /** The moment the power actually changed (last/first valid meter reply). */
    at: Date;
}

/**
 * Detects grid power availability from the energy meter replies.
 * The meter is powered from the grid, so a silent meter means there is no power,
 * provided that it stays silent after the serial port has been reopened: otherwise
 * a stalled USB adapter would be reported as an outage.
 */
@Injectable()
export class PowerStateService {
    private state = PowerState.Unknown;
    private lastGoodReadingAt: Date | null = null;
    private goodStreakStartedAt: Date | null = null;
    private goodStreak = 0;
    private isLowVoltage = false;
    private monitoringStartedAt: Date | null = null;
    private powerOffSince: Date | null = null;

    private stateChangesSubject = new Subject<PowerStateChange>();
    get stateChanges(): Observable<PowerStateChange> {
        return this.stateChangesSubject.asObservable();
    }

    get currentState(): PowerState {
        return this.state;
    }

    get isPowerOff(): boolean {
        return this.state === PowerState.Off;
    }

    get lastGoodReading(): Date | null {
        return this.lastGoodReadingAt;
    }

    constructor(
        @Inject(WINSTON_LOGGER) private readonly logger: Logger,
        private readonly modbusService: ModbusService,
        private readonly telegramService: TelegramService,
        private readonly config: ConfigService,
    ) {}

    processReading(voltage: number, now: Date = new Date()) {
        this.isLowVoltage = !(voltage >= Constants.MinGridVoltage);
        if (this.isLowVoltage) {
            this.goodStreak = 0;
            this.goodStreakStartedAt = null;
            return;
        }
        this.lastGoodReadingAt = now;
        if (this.goodStreak === 0) {
            this.goodStreakStartedAt = now;
        }
        this.goodStreak++;

        if (this.state !== PowerState.On && this.goodStreak >= Constants.PowerRestoreReadings) {
            this.changeState(PowerState.On, this.goodStreakStartedAt);
        }
    }

    check(now: Date = new Date()) {
        if (this.state === PowerState.Off) {
            return;
        }
        // If the port itself cannot be opened, the silence says nothing about the power
        if (!this.modbusService.isPortHealthy()) {
            return;
        }
        if (!this.monitoringStartedAt) {
            this.monitoringStartedAt = now;
        }
        const lastSeen = this.lastGoodReadingAt ?? this.monitoringStartedAt;
        if (now.getTime() - lastSeen.getTime() < Constants.PowerOutageTimeout) {
            return;
        }
        if (this.isLowVoltage || this.isSilenceConfirmed(now)) {
            this.goodStreak = 0;
            this.goodStreakStartedAt = null;
            this.changeState(PowerState.Off, lastSeen);
        }
    }

    private isSilenceConfirmed(now: Date): boolean {
        const silentSince = this.modbusService.getSilentSince();
        return (
            silentSince !== null &&
            now.getTime() - silentSince.getTime() >= Constants.ReopenedPortSilence
        );
    }

    private changeState(state: PowerState, at: Date) {
        const previous = this.state;
        this.state = state;
        this.logger.info(
            `[${PowerStateService.name}].${this.changeState.name} => ` +
                `Power state changed '${previous}' -> '${state}' at ${at.toISOString()}`,
        );

        if (previous === PowerState.On && state === PowerState.Off) {
            this.notify('PowerMonitor: Power outage detected');
        }
        if (previous === PowerState.Off && state === PowerState.On && this.powerOffSince) {
            const duration = formatDuration(at.getTime() - this.powerOffSince.getTime());
            this.notify(`PowerMonitor: Power restored. Outage duration: ${duration}`);
        }
        this.powerOffSince = state === PowerState.Off ? at : null;

        this.stateChangesSubject.next({ previous, state, at });
    }

    private notify(message: string) {
        if (this.config.isDevEnvironment) {
            return;
        }
        this.telegramService.sendTelegramMessage(message).catch((error) => {
            this.logger.debug(`[${PowerStateService.name}].${this.notify.name} => Error: ${error}`);
        });
    }
}

export function formatDuration(ms: number): string {
    const totalMinutes = Math.max(0, Math.round(ms / 60000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}
