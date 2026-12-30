package com.surajd.rentmanager;

import static org.junit.Assert.*;

import org.junit.Test;

import java.time.LocalDateTime;
import java.time.YearMonth;

public class RemindersTest {
    public RemindersTest() throws Exception { }

    private final Reminders r = new Reminders("{\"on\":true,\"day\":5,\"hour\":10,\"tenants\":["
            + "{\"from\":\"2025-03\",\"to\":\"\",\"due\":10500,\"balances\":{\"2026-12\":0}},"
            + "{\"from\":\"2026-06\",\"to\":\"2026-12\",\"due\":8000,\"balances\":{\"2026-12\":3000}},"
            + "{\"from\":\"2027-02\",\"to\":\"\",\"due\":7000,\"balances\":{}}]}");

    @Test public void countsOnlyWhatIsStillOwed() {
        assertArrayEquals(new double[]{1, 3000}, r.owed(YearMonth.of(2026, 12)), 0);
    }
    @Test public void newMonthIsDueWithoutOpeningTheApp() {
        assertArrayEquals(new double[]{1, 10500}, r.owed(YearMonth.of(2027, 1)), 0);
    }
    @Test public void checksOnceADay() {
        assertEquals(LocalDateTime.of(2026, 12, 31, 10, 0), r.next(LocalDateTime.of(2026, 12, 31, 9, 59)));
        assertEquals(LocalDateTime.of(2027, 1, 1, 10, 0), r.next(LocalDateTime.of(2026, 12, 31, 10, 0)));
        assertFalse(r.started(LocalDateTime.of(2027, 1, 4, 10, 0)));
        assertTrue(r.started(LocalDateTime.of(2027, 1, 5, 10, 0)));
    }
}
