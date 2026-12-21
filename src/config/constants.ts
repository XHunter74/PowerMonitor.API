export class Intervals {
    public static OneSecond = 1000;
    public static OneMinute = 60 * 1000;
    public static OneHour = 60 * 60 * 1000;
    public static OneDay = 24 * 60 * 60 * 1000;
}

export class Constants {
    public static DefaultConfig = 'development.env';
    public static dataKeys = {
        sysInfo: 'sys-info',
        boardVersion: 'board-version',
        coefficients: 'coefficients',
    };
    public static RebootDuration = 120000;
    public static StartYear = 2019;
    public static NetworkWaitingDelay = 30000;
    public static PingDelay = 500;
    public static HashCostFactor = 10;
    public static CacheTtl = Intervals.OneHour;
    public static ApmDefaultEnvironment = 'development';
    public static ProductionEnvironment = 'production';
    public static MaxVoltage = 400;
    public static MaxAmperage = 40;
    public static SerialDataTimeout = 20000; // 20 seconds
    // The meter is powered from the grid: no valid reply for this long means a power outage
    public static PowerOutageTimeout = 5000; // 5 seconds
    // Consecutive valid meter replies needed to consider the power restored
    public static PowerRestoreReadings = 3;
    // Readings below this voltage are not treated as a sign of available power
    public static MinGridVoltage = 50;
    public static CacheOneDay = Intervals.OneDay;
}

export class IntervalsInSeconds {
    public static OneMinute = 60;
    public static OneHour = 60 * 60;
    public static OneDay = 24 * 60 * 60;
}
