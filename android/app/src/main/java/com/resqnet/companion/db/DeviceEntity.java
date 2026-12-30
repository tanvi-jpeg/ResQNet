package com.resqnet.companion.db;

import androidx.annotation.NonNull;
import androidx.room.Entity;
import androidx.room.PrimaryKey;

@Entity(tableName = "devices")
public class DeviceEntity {
    @PrimaryKey
    @NonNull
    public String address = "";
    public String name;
    public int lastRssi;
    public long lastSeenAt;
    public boolean relayEligible;
}
